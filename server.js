// ERP Fake de Boletos — servidor de testes para integração com gestores de condomínio.
// Sem dependências: só Node.js 18+. Rode com `node server.js`.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const B = require('./lib/boleto');

// ------------------------------------------------------------------ config
carregarEnv(path.join(__dirname, '.env'));
const CFG = {
  porta: Number(process.env.PORT || 4010),
  apiKey: process.env.ERP_API_KEY || 'erp-teste-123',
  tz: process.env.TZ_ERP || 'America/Sao_Paulo',
  latenciaMs: Number(process.env.LATENCIA_MS || 0),
  taxaErro: Number(process.env.TAXA_ERRO || 0), // 0 a 1 — fração de requisições que devolvem 500
  banco: process.env.BANCO_CODIGO || '999',
  urlPublica: process.env.URL_PUBLICA || '',
  arquivoDb: process.env.DB_PATH || path.join(__dirname, 'data', 'db.json'),
  painelUsuario: process.env.PAINEL_USUARIO || 'admin',
  painelSenha: process.env.PAINEL_SENHA || '',
};

function carregarEnv(arq) {
  if (!fs.existsSync(arq)) return;
  for (const linha of fs.readFileSync(arq, 'utf8').split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// ------------------------------------------------------------------ banco em arquivo
let db;
function dbVazio() {
  return { seq: { nossoNumero: 1000 }, condominios: [], unidades: [], boletos: [], webhooks: [], entregas: [], idempotencia: {} };
}
// Com DATABASE_URL (Postgres do Neon) os dados sobrevivem a reinício e deploy; sem ela, arquivo data/db.json.
const banco = process.env.DATABASE_URL ? require('./lib/armazenamento').criarArmazenamentoNeon(process.env.DATABASE_URL) : null;
function salvar() {
  if (banco) return void banco.gravar(db);
  fs.mkdirSync(path.dirname(CFG.arquivoDb), { recursive: true });
  fs.writeFileSync(CFG.arquivoDb, JSON.stringify(db, null, 2));
}
async function carregar() {
  const salvo = banco ? await banco.carregar() : fs.existsSync(CFG.arquivoDb) ? JSON.parse(fs.readFileSync(CFG.arquivoDb, 'utf8')) : null;
  if (salvo) db = { ...dbVazio(), ...salvo };
  else semear();
  console.log(`Dados em: ${banco ? `Postgres (${banco.endpoint() ? new URL(banco.endpoint()).host : 'neon'})` : CFG.arquivoDb}`);
}
function semear() {
  db = dbVazio();
  const c = criarCondominio({ nome: 'Condomínio Residencial Teste', cidade: 'Fortaleza', uf: 'CE' });
  const nomes = ['Ana Souza', 'Bruno Lima', 'Carla Mendes', 'Diego Rocha', 'Elisa Martins', 'Felipe Araújo'];
  nomes.forEach((nome, i) => {
    criarUnidade(c.id, {
      bloco: i < 3 ? 'A' : 'B',
      numero: String(101 + (i % 3) * 100),
      fracao_ideal: i % 2 ? 0.18 : 0.15,
      responsavel: {
        nome,
        cpf: B.cpfFake(),
        email: nome.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '').replace(' ', '.') + '@exemplo.com',
        telefone: '+55859' + String(80000000 + i * 1111111).slice(0, 8),
      },
    });
  });
  salvar();
}

// ------------------------------------------------------------------ utilidades
const id = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;
const agoraISO = () => new Date().toISOString();
const hojeISO = () => new Date().toLocaleDateString('sv-SE', { timeZone: CFG.tz });
const dataValida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const centavos = (v) => Math.round(Number(v) * 100);
const reais = (c) => Math.round(c) / 100;
const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataBR = (iso) => iso.split('-').reverse().join('/');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

class Erro extends Error {
  constructor(status, codigo, mensagem, detalhes) {
    super(mensagem);
    Object.assign(this, { status, codigo, detalhes });
  }
}

// ------------------------------------------------------------------ domínio
function criarCondominio(dados) {
  if (!dados.nome) throw new Erro(422, 'validacao', 'Campo "nome" é obrigatório');
  const c = {
    id: id('cond'),
    nome: dados.nome,
    cnpj: dados.cnpj || B.cnpjFake(),
    cidade: dados.cidade || null,
    uf: dados.uf || null,
    external_id: dados.external_id || null,
    conta: { agencia: '0001', conta: String(crypto.randomInt(1000000, 9999999)), carteira: '17' },
    created_at: agoraISO(),
  };
  db.condominios.push(c);
  return c;
}

function criarUnidade(condominioId, dados) {
  achar('condominios', condominioId);
  if (!dados.numero) throw new Erro(422, 'validacao', 'Campo "numero" é obrigatório');
  const r = dados.responsavel || {};
  const u = {
    id: id('uni'),
    condominio_id: condominioId,
    bloco: dados.bloco || null,
    numero: String(dados.numero),
    fracao_ideal: dados.fracao_ideal != null ? Number(dados.fracao_ideal) : null,
    external_id: dados.external_id || null,
    responsavel: {
      nome: r.nome || 'Responsável não informado',
      cpf: (r.cpf || B.cpfFake()).replace(/\D/g, ''),
      email: r.email || null,
      telefone: r.telefone || null,
    },
    created_at: agoraISO(),
  };
  db.unidades.push(u);
  return u;
}

function achar(colecao, valorId) {
  const item = db[colecao].find((x) => x.id === valorId || (x.external_id && x.external_id === valorId));
  if (!item) throw new Erro(404, 'nao_encontrado', `${colecao.slice(0, -1)} "${valorId}" não encontrado`);
  return item;
}

function criarBoleto(dados) {
  const erros = [];
  if (!dados.unidade_id) erros.push('unidade_id é obrigatório');
  if (!(Number(dados.valor) > 0)) erros.push('valor deve ser maior que zero');
  if (!dataValida(dados.vencimento || '')) erros.push('vencimento deve estar no formato AAAA-MM-DD');
  if (erros.length) throw new Erro(422, 'validacao', 'Dados inválidos', erros);

  const unidade = achar('unidades', dados.unidade_id);
  const cond = achar('condominios', unidade.condominio_id);
  const valorCentavos = centavos(dados.valor);
  const nossoNumero = String(++db.seq.nossoNumero).padStart(11, '0');
  const codigos = B.gerarCodigos({
    banco: CFG.banco, valorCentavos, vencimento: dados.vencimento, nossoNumero,
    agencia: cond.conta.agencia, conta: cond.conta.conta, carteira: cond.conta.carteira,
  });
  const bol = {
    id: id('bol'),
    external_id: dados.external_id || null,
    condominio_id: cond.id,
    unidade_id: unidade.id,
    competencia: dados.competencia || dados.vencimento.slice(0, 7),
    descricao: dados.descricao || 'Taxa condominial',
    valor: reais(valorCentavos),
    vencimento: dados.vencimento,
    multa_percentual: dados.multa_percentual != null ? Number(dados.multa_percentual) : 2,
    juros_mes_percentual: dados.juros_mes_percentual != null ? Number(dados.juros_mes_percentual) : 1,
    status: 'aberto',
    nosso_numero: nossoNumero,
    linha_digitavel: codigos.linhaDigitavel,
    linha_digitavel_formatada: codigos.linhaFormatada,
    codigo_barras: codigos.codigoBarras,
    pix_copia_cola: B.pixCopiaECola({ valorCentavos, txid: 'ERPFAKE' + nossoNumero }),
    pagador: { nome: unidade.responsavel.nome, cpf: unidade.responsavel.cpf, unidade: rotuloUnidade(unidade) },
    pagamento: null,
    cancelado_em: null,
    metadata: dados.metadata || {},
    created_at: agoraISO(),
    updated_at: agoraISO(),
  };
  if (bol.vencimento < hojeISO()) bol.status = 'vencido';
  db.boletos.push(bol);
  return bol;
}

function rotuloUnidade(u) {
  return (u.bloco ? `Bloco ${u.bloco} - ` : '') + `Unidade ${u.numero}`;
}

function encargos(bol, dataPagto) {
  if (dataPagto <= bol.vencimento) return { multa: 0, juros: 0 };
  const base = centavos(bol.valor);
  const dias = Math.round((Date.parse(dataPagto) - Date.parse(bol.vencimento)) / 86400000);
  return {
    multa: Math.round((base * bol.multa_percentual) / 100),
    juros: Math.round(((base * bol.juros_mes_percentual) / 100 / 30) * dias),
  };
}

function apresentar(bol) {
  return { ...bol, url_boleto: `${baseUrl()}/boletos/${bol.id}` };
}
let ultimaBase = '';
function baseUrl() {
  return CFG.urlPublica || ultimaBase || `http://localhost:${CFG.porta}`;
}

// Marca como vencidos os boletos em aberto com vencimento passado.
function rodarVencimentos() {
  const hoje = hojeISO();
  let mudou = false;
  for (const b of db.boletos) {
    if (b.status === 'aberto' && b.vencimento < hoje) {
      b.status = 'vencido';
      b.updated_at = agoraISO();
      mudou = true;
      dispararEvento('boleto.vencido', apresentar(b));
    }
  }
  if (mudou) salvar();
}

// ------------------------------------------------------------------ webhooks
const EVENTOS = ['boleto.criado', 'boleto.atualizado', 'boleto.pago', 'boleto.cancelado', 'boleto.vencido', 'webhook.teste'];

function dispararEvento(evento, dados) {
  for (const w of db.webhooks) {
    if (!w.ativo) continue;
    if (w.eventos.length && !w.eventos.includes(evento) && evento !== 'webhook.teste') continue;
    entregar(w, { id: id('evt'), evento, criado_em: agoraISO(), dados }, 1);
  }
}

async function entregar(w, evento, tentativa) {
  const corpo = JSON.stringify(evento);
  const assinatura = 'sha256=' + crypto.createHmac('sha256', w.segredo).update(corpo).digest('hex');
  const registro = {
    id: id('ent'), webhook_id: w.id, url: w.url, evento: evento.evento, evento_id: evento.id,
    tentativa, status_http: null, erro: null, duracao_ms: null, em: agoraISO(),
  };
  const t0 = Date.now();
  try {
    const resp = await fetch(w.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'ERP-Fake-Webhooks/1.0',
        'X-ERP-Evento': evento.evento,
        'X-ERP-Evento-Id': evento.id,
        'X-ERP-Tentativa': String(tentativa),
        'X-ERP-Assinatura': assinatura,
      },
      body: corpo,
      signal: AbortSignal.timeout(10000),
    });
    registro.status_http = resp.status;
    if (!resp.ok) registro.erro = `HTTP ${resp.status}`;
  } catch (e) {
    registro.erro = e.name === 'TimeoutError' ? 'timeout (10s)' : e.cause?.code || e.message;
  }
  registro.duracao_ms = Date.now() - t0;
  db.entregas.unshift(registro);
  db.entregas = db.entregas.slice(0, 300);
  salvar();
  const esperas = [5000, 30000, 120000]; // novas tentativas: 5s, 30s, 2min
  if (registro.erro && tentativa <= esperas.length) {
    setTimeout(() => entregar(w, evento, tentativa + 1), esperas[tentativa - 1]);
  }
}

// ------------------------------------------------------------------ roteador
const rotas = [];
const rota = (metodo, padrao, fn, opts = {}) => {
  const chaves = [];
  const re = new RegExp('^' + padrao.replace(/:(\w+)/g, (_, k) => (chaves.push(k), '([^/]+)')) + '/?$');
  rotas.push({ metodo, re, chaves, fn, ...opts });
};

function paginar(lista, q) {
  const pagina = Math.max(1, Number(q.get('page') || q.get('pagina') || 1));
  const por = Math.min(200, Math.max(1, Number(q.get('per_page') || q.get('por_pagina') || 50)));
  return {
    dados: lista.slice((pagina - 1) * por, pagina * por),
    paginacao: { pagina, por_pagina: por, total: lista.length, total_paginas: Math.ceil(lista.length / por) || 1 },
  };
}

// --- saúde e utilidades
rota('GET', '/api/v1/health', () => ({ status: 'ok', hoje: hojeISO(), versao: '1.1.0', armazenamento: banco ? 'postgres' : 'arquivo' }), { publica: true });
rota('POST', '/api/v1/utils/validar-linha-digitavel', ({ body }) => B.validarLinhaDigitavel(body.linha_digitavel || ''));

// --- condomínios
rota('GET', '/api/v1/condominios', ({ q }) => paginar(db.condominios, q));
rota('POST', '/api/v1/condominios', ({ body }) => {
  const c = criarCondominio(body);
  salvar();
  return [201, c];
});
rota('GET', '/api/v1/condominios/:id', ({ p }) => achar('condominios', p.id));
rota('PATCH', '/api/v1/condominios/:id', ({ p, body }) => {
  const c = achar('condominios', p.id);
  if (body.nome !== undefined && !String(body.nome).trim()) throw new Erro(422, 'validacao', 'Campo "nome" não pode ficar vazio');
  for (const k of ['nome', 'cnpj', 'cidade', 'uf', 'external_id']) if (body[k] !== undefined) c[k] = body[k] === '' ? null : body[k];
  if (c.cnpj) c.cnpj = String(c.cnpj).replace(/\D/g, '');
  c.updated_at = agoraISO();
  salvar();
  return c;
});
// Exclusão: com boletos, exige ?forcar=true (apaga os boletos juntos, sem webhook).
rota('DELETE', '/api/v1/condominios/:id', ({ p, q }) => {
  const c = achar('condominios', p.id);
  const qtd = db.boletos.filter((b) => b.condominio_id === c.id).length;
  if (qtd && q.get('forcar') !== 'true') throw new Erro(409, 'tem_boletos', `O condomínio tem ${qtd} boleto(s). Envie ?forcar=true para apagar junto`);
  db.boletos = db.boletos.filter((b) => b.condominio_id !== c.id);
  db.unidades = db.unidades.filter((u) => u.condominio_id !== c.id);
  db.condominios = db.condominios.filter((x) => x !== c);
  salvar();
  return [204, null];
});

// --- unidades
rota('GET', '/api/v1/condominios/:id/unidades', ({ p, q }) => {
  const c = achar('condominios', p.id);
  return paginar(db.unidades.filter((u) => u.condominio_id === c.id), q);
});
rota('POST', '/api/v1/condominios/:id/unidades', ({ p, body }) => {
  const c = achar('condominios', p.id);
  const u = criarUnidade(c.id, body);
  salvar();
  return [201, u];
});
// Gera vários apartamentos: blocos × andares × aptos por andar (número = andar + sequência, ex.: 101, 102, 201...).
rota('POST', '/api/v1/condominios/:id/unidades/lote', ({ p, body }) => {
  const c = achar('condominios', p.id);
  const blocos = [].concat(body.blocos ?? []).map((b) => String(b).trim()).filter(Boolean);
  const andares = Number(body.andares), porAndar = Number(body.aptos_por_andar), inicio = Number(body.andar_inicial ?? 1);
  const erros = [];
  if (!(Number.isInteger(andares) && andares >= 1 && andares <= 50)) erros.push('andares deve ser um inteiro de 1 a 50');
  if (!(Number.isInteger(porAndar) && porAndar >= 1 && porAndar <= 20)) erros.push('aptos_por_andar deve ser um inteiro de 1 a 20');
  if (!(Number.isInteger(inicio) && inicio >= 0)) erros.push('andar_inicial deve ser um inteiro >= 0');
  if (erros.length) throw new Erro(422, 'validacao', 'Dados inválidos', erros);
  const lista = blocos.length ? blocos : [null];
  if (lista.length * andares * porAndar > 1000) throw new Erro(422, 'validacao', 'Máximo de 1000 unidades por vez');
  const existe = new Set(db.unidades.filter((u) => u.condominio_id === c.id).map((u) => `${u.bloco || ''}|${u.numero}`));
  const criadas = [], ignoradas = [];
  for (const bloco of lista) for (let a = inicio; a < inicio + andares; a++) for (let n = 1; n <= porAndar; n++) {
    const numero = String(a * 100 + n);
    if (existe.has(`${bloco || ''}|${numero}`)) { ignoradas.push((bloco ? `${bloco}-` : '') + numero); continue; }
    criadas.push(criarUnidade(c.id, { bloco, numero, responsavel: { nome: `Morador ${bloco ? bloco + '-' : ''}${numero}` } }));
  }
  salvar();
  return [201, { quantidade: criadas.length, ignoradas, dados: criadas }];
});
rota('GET', '/api/v1/unidades/:id', ({ p }) => achar('unidades', p.id));
rota('PATCH', '/api/v1/unidades/:id', ({ p, body }) => {
  const u = achar('unidades', p.id);
  if (body.numero !== undefined && !String(body.numero).trim()) throw new Erro(422, 'validacao', 'Campo "numero" não pode ficar vazio');
  if (body.bloco !== undefined) u.bloco = body.bloco || null;
  if (body.numero !== undefined) u.numero = String(body.numero);
  if (body.fracao_ideal !== undefined) u.fracao_ideal = body.fracao_ideal === null || body.fracao_ideal === '' ? null : Number(body.fracao_ideal);
  if (body.external_id !== undefined) u.external_id = body.external_id || null;
  if (body.responsavel) {
    for (const k of ['nome', 'email', 'telefone']) if (body.responsavel[k] !== undefined) u.responsavel[k] = body.responsavel[k] || null;
    if (body.responsavel.cpf) u.responsavel.cpf = String(body.responsavel.cpf).replace(/\D/g, '');
    if (!u.responsavel.nome) u.responsavel.nome = 'Responsável não informado';
  }
  u.updated_at = agoraISO();
  salvar();
  return u;
});
rota('DELETE', '/api/v1/unidades/:id', ({ p, q }) => {
  const u = achar('unidades', p.id);
  const qtd = db.boletos.filter((b) => b.unidade_id === u.id).length;
  if (qtd && q.get('forcar') !== 'true') throw new Erro(409, 'tem_boletos', `A unidade tem ${qtd} boleto(s). Envie ?forcar=true para apagar junto`);
  db.boletos = db.boletos.filter((b) => b.unidade_id !== u.id);
  db.unidades = db.unidades.filter((x) => x !== u);
  salvar();
  return [204, null];
});

// --- boletos
rota('GET', '/api/v1/boletos', ({ q }) => {
  let l = db.boletos;
  const f = (k) => q.get(k);
  if (f('status')) l = l.filter((b) => f('status').split(',').includes(b.status));
  if (f('condominio_id')) { const c = achar('condominios', f('condominio_id')); l = l.filter((b) => b.condominio_id === c.id); }
  if (f('unidade_id')) { const u = achar('unidades', f('unidade_id')); l = l.filter((b) => b.unidade_id === u.id); }
  if (f('competencia')) l = l.filter((b) => b.competencia === f('competencia'));
  if (f('vencimento_de')) l = l.filter((b) => b.vencimento >= f('vencimento_de'));
  if (f('vencimento_ate')) l = l.filter((b) => b.vencimento <= f('vencimento_ate'));
  if (f('atualizado_desde')) l = l.filter((b) => b.updated_at >= f('atualizado_desde'));
  l = [...l].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const r = paginar(l, q);
  r.dados = r.dados.map(apresentar);
  return r;
});

rota('POST', '/api/v1/boletos', ({ body }) => {
  const b = criarBoleto(body);
  salvar();
  dispararEvento('boleto.criado', apresentar(b));
  return [201, apresentar(b)];
}, { idempotente: true });

rota('POST', '/api/v1/boletos/lote', ({ body }) => {
  const cond = achar('condominios', body.condominio_id || '');
  if (!dataValida(body.vencimento || '')) throw new Erro(422, 'validacao', 'vencimento deve estar no formato AAAA-MM-DD');
  const unidades = db.unidades.filter((u) => u.condominio_id === cond.id);
  if (!unidades.length) throw new Erro(422, 'validacao', 'O condomínio não tem unidades cadastradas');
  const competencia = body.competencia || body.vencimento.slice(0, 7);
  if (!body.permitir_duplicado) {
    const ja = db.boletos.some((b) => b.condominio_id === cond.id && b.competencia === competencia && b.status !== 'cancelado' && (b.descricao === (body.descricao || 'Taxa condominial')));
    if (ja) throw new Erro(409, 'conflito', `Já existem boletos para a competência ${competencia}. Envie "permitir_duplicado": true para gerar mesmo assim.`);
  }

  let valores;
  if (body.valor_por_unidade) {
    valores = unidades.map(() => centavos(body.valor_por_unidade));
  } else if (body.valor_total) {
    const total = centavos(body.valor_total);
    const porFracao = body.rateio === 'fracao_ideal' && unidades.every((u) => u.fracao_ideal);
    const pesos = unidades.map((u) => (porFracao ? u.fracao_ideal : 1));
    const somaPesos = pesos.reduce((a, b) => a + b, 0);
    valores = pesos.map((p) => Math.floor((total * p) / somaPesos));
    valores[0] += total - valores.reduce((a, b) => a + b, 0); // sobra de centavos na 1ª unidade
  } else {
    throw new Erro(422, 'validacao', 'Informe "valor_por_unidade" ou "valor_total"');
  }

  const criados = unidades.map((u, i) => criarBoleto({
    unidade_id: u.id, valor: valores[i] / 100, vencimento: body.vencimento, competencia,
    descricao: body.descricao, multa_percentual: body.multa_percentual, juros_mes_percentual: body.juros_mes_percentual,
  }));
  salvar();
  criados.forEach((b) => dispararEvento('boleto.criado', apresentar(b)));
  return [201, { quantidade: criados.length, valor_total: reais(valores.reduce((a, b) => a + b, 0)), dados: criados.map(apresentar) }];
}, { idempotente: true });

rota('GET', '/api/v1/boletos/:id', ({ p }) => apresentar(achar('boletos', p.id)));

rota('PATCH', '/api/v1/boletos/:id', ({ p, body }) => {
  const b = achar('boletos', p.id);
  if (!['aberto', 'vencido'].includes(b.status)) throw new Erro(409, 'conflito', `Boleto ${b.status} não pode ser alterado`);
  if (body.vencimento && !dataValida(body.vencimento)) throw new Erro(422, 'validacao', 'vencimento inválido');
  if (body.valor != null && !(Number(body.valor) > 0)) throw new Erro(422, 'validacao', 'valor inválido');
  for (const k of ['descricao', 'metadata', 'external_id', 'multa_percentual', 'juros_mes_percentual']) if (body[k] !== undefined) b[k] = body[k];
  if (body.vencimento || body.valor != null) {
    if (body.vencimento) b.vencimento = body.vencimento;
    if (body.valor != null) b.valor = reais(centavos(body.valor));
    const cond = achar('condominios', b.condominio_id);
    const c = B.gerarCodigos({ banco: CFG.banco, valorCentavos: centavos(b.valor), vencimento: b.vencimento, nossoNumero: b.nosso_numero, agencia: cond.conta.agencia, conta: cond.conta.conta, carteira: cond.conta.carteira });
    Object.assign(b, { linha_digitavel: c.linhaDigitavel, linha_digitavel_formatada: c.linhaFormatada, codigo_barras: c.codigoBarras, pix_copia_cola: B.pixCopiaECola({ valorCentavos: centavos(b.valor), txid: 'ERPFAKE' + b.nosso_numero }) });
    b.status = b.vencimento < hojeISO() ? 'vencido' : 'aberto';
  }
  b.updated_at = agoraISO();
  salvar();
  dispararEvento('boleto.atualizado', apresentar(b));
  return apresentar(b);
});

rota('POST', '/api/v1/boletos/:id/cancelar', ({ p, body }) => {
  const b = achar('boletos', p.id);
  if (b.status === 'pago') throw new Erro(409, 'conflito', 'Boleto pago não pode ser cancelado');
  if (b.status === 'cancelado') return apresentar(b);
  Object.assign(b, { status: 'cancelado', cancelado_em: agoraISO(), motivo_cancelamento: body.motivo || null, updated_at: agoraISO() });
  salvar();
  dispararEvento('boleto.cancelado', apresentar(b));
  return apresentar(b);
});

// Simula a baixa por pagamento (o que o banco faria).
rota('POST', '/api/v1/boletos/:id/simular-pagamento', ({ p, body }) => {
  const b = achar('boletos', p.id);
  if (b.status === 'pago') throw new Erro(409, 'conflito', 'Boleto já está pago');
  if (b.status === 'cancelado') throw new Erro(409, 'conflito', 'Boleto cancelado não pode ser pago');
  const data = body.data_pagamento || hojeISO();
  if (!dataValida(data)) throw new Erro(422, 'validacao', 'data_pagamento inválida');
  const enc = encargos(b, data);
  const devido = centavos(b.valor) + enc.multa + enc.juros;
  const pago = body.valor_pago != null ? centavos(body.valor_pago) : devido;
  b.status = 'pago';
  b.pagamento = {
    data_pagamento: data,
    data_credito: body.data_credito || data,
    valor_pago: reais(pago),
    multa: reais(enc.multa),
    juros: reais(enc.juros),
    meio: body.meio === 'pix' ? 'pix' : 'boleto',
    diferenca: reais(pago - devido),
  };
  b.updated_at = agoraISO();
  salvar();
  dispararEvento('boleto.pago', apresentar(b));
  return apresentar(b);
});

// --- webhooks
rota('GET', '/api/v1/webhooks', () => ({ dados: db.webhooks, eventos_disponiveis: EVENTOS }));
rota('POST', '/api/v1/webhooks', ({ body }) => {
  try { new URL(body.url); } catch { throw new Erro(422, 'validacao', 'url inválida'); }
  const eventos = Array.isArray(body.eventos) ? body.eventos : [];
  const invalidos = eventos.filter((e) => !EVENTOS.includes(e));
  if (invalidos.length) throw new Erro(422, 'validacao', 'Eventos desconhecidos', invalidos);
  const w = { id: id('wh'), url: body.url, eventos, ativo: true, segredo: body.segredo || 'whsec_' + crypto.randomBytes(16).toString('hex'), created_at: agoraISO() };
  db.webhooks.push(w);
  salvar();
  return [201, w];
});
rota('DELETE', '/api/v1/webhooks/:id', ({ p }) => {
  const w = achar('webhooks', p.id);
  db.webhooks = db.webhooks.filter((x) => x !== w);
  salvar();
  return [204, null];
});
rota('POST', '/api/v1/webhooks/:id/testar', ({ p }) => {
  const w = achar('webhooks', p.id);
  entregar(w, { id: id('evt'), evento: 'webhook.teste', criado_em: agoraISO(), dados: { mensagem: 'Webhook de teste do ERP Fake' } }, 1);
  return [202, { enviado: true }];
});
rota('GET', '/api/v1/webhooks/entregas', ({ q }) => paginar(db.entregas, q));

// --- administração do ambiente de teste
rota('POST', '/api/v1/admin/reset', () => { semear(); return { ok: true, mensagem: 'Base recriada com dados de exemplo' }; });
rota('POST', '/api/v1/admin/rodar-vencimentos', () => { rodarVencimentos(); return { ok: true }; });

// --- páginas (sem autenticação: só para uso local)
rota('GET', '/', () => ({ __html: fs.readFileSync(path.join(__dirname, 'public', 'painel.html'), 'utf8').replace('__API_KEY__', CFG.apiKey) }), { publica: true });
rota('GET', '/boletos/:id', ({ p }) => ({ __html: paginaBoleto(achar('boletos', p.id)) }), { publica: true });

// ------------------------------------------------------------------ página do boleto
function paginaBoleto(b) {
  const cond = db.condominios.find((c) => c.id === b.condominio_id) || {};
  const carimbo = { pago: 'PAGO', cancelado: 'CANCELADO', vencido: 'VENCIDO' }[b.status];
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Boleto de teste ${esc(b.nosso_numero)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font-family:Arial,Helvetica,sans-serif;background:#eee;margin:0;padding:24px;color:#111}
.folha{background:#fff;max-width:760px;margin:auto;padding:24px;position:relative;overflow:hidden}
.aviso{background:#b00020;color:#fff;text-align:center;font-weight:bold;padding:8px;margin-bottom:16px;letter-spacing:.5px}
.marca{position:absolute;top:42%;left:-10%;width:120%;text-align:center;transform:rotate(-24deg);font-size:64px;font-weight:900;color:rgba(176,0,32,.12);pointer-events:none}
table{width:100%;border-collapse:collapse;font-size:12px}td{border:1px solid #333;padding:4px 6px;vertical-align:top}
td small{display:block;color:#555;font-size:10px}.cab td{border:none;border-bottom:2px solid #000;font-size:18px;font-weight:bold}
.linha{font-family:monospace;font-size:15px;text-align:right}.barras{margin-top:12px}
.pix{margin-top:16px;font-size:11px;word-break:break-all;background:#f6f6f6;padding:8px}
.carimbo{position:absolute;top:150px;right:200px;border:4px solid #0a7d32;color:#0a7d32;font-size:28px;font-weight:900;padding:4px 14px;transform:rotate(8deg)}
.carimbo.cancelado,.carimbo.vencido{border-color:#b00020;color:#b00020}
@media print{body{background:#fff;padding:0}}
</style></head><body><div class="folha">
<div class="aviso">DOCUMENTO DE TESTE — SEM VALOR — NÃO PAGUE</div>
<div class="marca">AMBIENTE DE TESTE</div>
${carimbo ? `<div class="carimbo ${b.status}">${carimbo}</div>` : ''}
<table class="cab"><tr><td style="width:120px">${esc(CFG.banco)}-9</td><td class="linha">${esc(b.linha_digitavel_formatada)}</td></tr></table>
<table>
<tr><td colspan="3"><small>Local de pagamento</small>Ambiente de testes — este boleto não pode ser pago</td><td><small>Vencimento</small><b>${dataBR(b.vencimento)}</b></td></tr>
<tr><td colspan="3"><small>Beneficiário</small>${esc(cond.nome)} — CNPJ ${esc(cond.cnpj)} (fictício)</td><td><small>Agência/Código beneficiário</small>${esc(cond.conta?.agencia)} / ${esc(cond.conta?.conta)}</td></tr>
<tr><td><small>Data do documento</small>${dataBR(b.created_at.slice(0, 10))}</td><td><small>Competência</small>${esc(b.competencia)}</td><td><small>Carteira</small>${esc(cond.conta?.carteira)}</td><td><small>Nosso número</small>${esc(b.nosso_numero)}</td></tr>
<tr><td colspan="3" rowspan="2"><small>Instruções</small>${esc(b.descricao)}<br>Após o vencimento: multa de ${b.multa_percentual}% e juros de ${b.juros_mes_percentual}% ao mês.</td><td><small>(=) Valor do documento</small><b>${brl(centavos(b.valor))}</b></td></tr>
<tr><td><small>(=) Valor cobrado</small>${b.pagamento ? brl(centavos(b.pagamento.valor_pago)) : ''}</td></tr>
<tr><td colspan="4"><small>Pagador</small>${esc(b.pagador.nome)} — CPF ${esc(b.pagador.cpf)} (fictício) — ${esc(b.pagador.unidade)}</td></tr>
</table>
<div class="barras">${B.barrasSVG(b.codigo_barras)}</div>
<div class="pix"><b>Pix copia e cola (teste, chave inexistente):</b><br>${esc(b.pix_copia_cola)}</div>
</div></body></html>`;
}

// ------------------------------------------------------------------ servidor HTTP
function responder(res, status, corpo, extra = {}) {
  if (corpo && corpo.__html) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...extra });
    return res.end(corpo.__html);
  }
  if (status === 204 || corpo == null) { res.writeHead(status, extra); return res.end(); }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extra });
  res.end(JSON.stringify(corpo, null, 2));
}

function lerCorpo(req) {
  return new Promise((ok, falha) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > 2e6) falha(new Erro(413, 'muito_grande', 'Corpo muito grande')); });
    req.on('end', () => {
      if (!s) return ok({});
      try { ok(JSON.parse(s)); } catch { falha(new Erro(400, 'json_invalido', 'JSON inválido no corpo da requisição')); }
    });
    req.on('error', falha);
  });
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

const servidor = http.createServer(async (req, res) => {
  const t0 = Date.now();
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (!CFG.urlPublica && req.headers.host) {
    // Atrás de proxy (Render, Railway etc.) o TLS termina antes: respeita o protocolo original.
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    ultimaBase = `${proto}://${req.headers.host}`;
  }
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, X-API-Key, Content-Type, Idempotency-Key, X-Simular',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  };
  const fim = (status, corpo, extra) => {
    responder(res, status, corpo, { ...cors, ...extra });
    if (!url.pathname.startsWith('/api/v1/webhooks/entregas')) console.log(`${req.method} ${url.pathname} → ${status} (${Date.now() - t0}ms)`);
  };

  try {
    if (req.method === 'OPTIONS') return fim(204, null);

    // Senha no painel (só quando PAINEL_SENHA está definida), porque o painel embute a API key.
    if (CFG.painelSenha && req.method === 'GET' && url.pathname === '/') {
      const cred = Buffer.from((req.headers.authorization || '').replace(/^Basic\s+/i, ''), 'base64').toString();
      const i = cred.indexOf(':');
      if (i < 0 || cred.slice(0, i) !== CFG.painelUsuario || cred.slice(i + 1) !== CFG.painelSenha) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="ERP Fake", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Autenticação necessária');
      }
    }
    const r = rotas.find((x) => x.metodo === req.method && x.re.test(url.pathname));
    if (!r) throw new Erro(404, 'rota_inexistente', `Rota ${req.method} ${url.pathname} não existe`);

    if (!r.publica) {
      const chave = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'];
      if (chave !== CFG.apiKey) throw new Erro(401, 'nao_autorizado', 'API key ausente ou inválida (use Authorization: Bearer <chave>)');

      // Simulação de falhas para testar resiliência do cliente.
      const sim = String(req.headers['x-simular'] || '').toLowerCase();
      if (CFG.latenciaMs) await espera(CFG.latenciaMs);
      if (sim === 'lento') await espera(8000);
      if (sim === 'timeout') return await espera(120000);
      if (sim === 'erro-500' || (CFG.taxaErro && Math.random() < CFG.taxaErro)) throw new Erro(500, 'erro_interno', 'Erro simulado do ERP');
      if (sim === 'erro-503') { const e = new Erro(503, 'indisponivel', 'ERP em manutenção (simulado)'); e.headers = { 'Retry-After': '30' }; throw e; }
      if (sim === 'erro-429') { const e = new Erro(429, 'limite_excedido', 'Muitas requisições (simulado)'); e.headers = { 'Retry-After': '10' }; throw e; }
    }

    const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await lerCorpo(req) : {};
    const p = Object.fromEntries(r.chaves.map((k, i) => [k, decodeURIComponent(url.pathname.match(r.re)[i + 1])]));

    // Idempotência: mesma Idempotency-Key devolve a mesma resposta.
    const chaveIdem = r.idempotente && req.headers['idempotency-key'];
    if (chaveIdem && db.idempotencia[chaveIdem]) {
      const salvo = db.idempotencia[chaveIdem];
      return fim(salvo.status, salvo.corpo, { 'Idempotent-Replayed': 'true' });
    }

    let saida = await r.fn({ req, p, q: url.searchParams, body });
    let status = 200;
    if (Array.isArray(saida)) [status, saida] = saida;
    if (chaveIdem) { db.idempotencia[chaveIdem] = { status, corpo: saida }; salvar(); }
    fim(status, saida);
  } catch (e) {
    if (e instanceof Erro) return fim(e.status, { erro: { codigo: e.codigo, mensagem: e.message, detalhes: e.detalhes } }, e.headers);
    console.error(e);
    fim(500, { erro: { codigo: 'erro_interno', mensagem: e.message } });
  }
});

// Desligando (deploy, Render dormindo): espera a última gravação no Postgres
for (const sinal of ['SIGTERM', 'SIGINT']) {
  process.once(sinal, async () => {
    servidor.close();
    if (banco) await Promise.race([banco.descarregar(), espera(8000)]);
    process.exit(0);
  });
}

carregar().then(() => {
  rodarVencimentos();
  setInterval(rodarVencimentos, 60 * 1000);
  servidor.listen(CFG.porta, () => {
    console.log(`\nERP Fake de Boletos rodando em http://localhost:${CFG.porta}`);
    console.log(`Painel:   http://localhost:${CFG.porta}/`);
    console.log(`API:      http://localhost:${CFG.porta}/api/v1\n`);
  });
}).catch((e) => {
  // Sem os dados salvos o ERP não sobe: melhor falhar do que recriar o exemplo e sobrescrever o que estava guardado
  console.error('Não consegui carregar os dados:', e.message);
  process.exit(1);
});
