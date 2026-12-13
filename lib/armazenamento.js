'use strict';
/**
 * Guarda o estado do ERP Fake num Postgres do Neon pela API HTTP de SQL (sem dependências).
 * Tudo fica numa linha só (id = 1, coluna jsonb): o ERP é pequeno e isso mantém o resto do código igual.
 * Sem DATABASE_URL, o server.js continua usando o arquivo data/db.json.
 */

function endpoints(connStr) {
  if (process.env.NEON_SQL_URL) return [process.env.NEON_SQL_URL];
  const host = new URL(connStr.replace(/^postgres(ql)?:/, 'http:')).hostname;
  // Formato atual do driver (@neondatabase/serverless): troca o 1º rótulo do host por "api."; o antigo usa o host direto
  return [...new Set([`https://${host.replace(/^[^.]+\./, 'api.')}/sql`, `https://${host}/sql`])];
}

function criarArmazenamentoNeon(connStr) {
  const candidatos = endpoints(connStr);
  let url = null; // o endpoint que respondeu primeiro fica fixo

  async function sql(query, params = []) {
    const tentar = url ? [url] : candidatos;
    let ultimoErro;
    for (const u of tentar) {
      let r;
      try {
        r = await fetch(u, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Neon-Connection-String': connStr, 'Neon-Raw-Text-Output': 'true', 'Neon-Array-Mode': 'true' },
          body: JSON.stringify({ query, params }),
          signal: AbortSignal.timeout(15000),
        });
      } catch (e) { ultimoErro = new Error(`sem conexão com ${new URL(u).host}: ${e.message}`); continue; }
      const texto = await r.text();
      let j = null; try { j = JSON.parse(texto); } catch { /* resposta não JSON */ }
      // 404 ou resposta que não é da API de SQL: tenta o próximo formato de endereço
      if (!r.ok && (r.status === 404 || !j)) { ultimoErro = new Error(`HTTP ${r.status} em ${new URL(u).host}`); continue; }
      if (!r.ok) throw new Error(`Postgres: ${(j && j.message) || `HTTP ${r.status}`}`);
      url = u;
      const nomes = (j.fields || []).map((f) => f.name);
      return (j.rows || []).map((linha) => (Array.isArray(linha) ? Object.fromEntries(nomes.map((n, i) => [n, linha[i]])) : linha));
    }
    throw ultimoErro || new Error('Postgres sem resposta');
  }

  // Gravações em fila: cada uma espera a anterior; várias seguidas viram uma (a mais recente)
  let pendente = null, fila = Promise.resolve();
  function gravar(estado) {
    const primeira = pendente === null;
    pendente = JSON.stringify(estado);
    if (!primeira) return fila;
    fila = fila.then(async () => {
      const dados = pendente; pendente = null;
      await sql('insert into erp_fake_estado (id, dados, atualizado_em) values (1, $1::jsonb, now()) on conflict (id) do update set dados = excluded.dados, atualizado_em = now()', [dados]);
    }).catch((e) => console.error('[armazenamento] falha ao gravar:', e.message));
    return fila;
  }

  return {
    tipo: 'postgres',
    async carregar() {
      await sql('create table if not exists erp_fake_estado (id int primary key, dados jsonb not null, atualizado_em timestamptz not null default now())');
      const [linha] = await sql('select dados::text as dados from erp_fake_estado where id = 1');
      return linha ? JSON.parse(linha.dados) : null;
    },
    gravar,
    /** Espera as gravações pendentes (usado ao desligar). */
    descarregar: () => fila,
    endpoint: () => url,
  };
}

module.exports = { criarArmazenamentoNeon };
