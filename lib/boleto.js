// Cálculos de boleto no padrão FEBRABAN (código de barras de 44 posições
// e linha digitável de 47), usados só para gerar dados de TESTE.
// O código do banco padrão é 999, que não pertence a nenhum banco:
// os boletos passam nas validações de formato, mas não podem ser pagos.

'use strict';

const crypto = require('crypto');

function mod10(num) {
  let soma = 0;
  let peso = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    let p = Number(num[i]) * peso;
    if (p > 9) p = Math.floor(p / 10) + (p % 10);
    soma += p;
    peso = peso === 2 ? 1 : 2;
  }
  return String((10 - (soma % 10)) % 10);
}

function mod11Barras(num) {
  let soma = 0;
  let peso = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    soma += Number(num[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const dv = 11 - (soma % 11);
  return String(dv === 0 || dv === 10 || dv === 11 ? 1 : dv);
}

// Fator de vencimento: dias desde 07/10/1997. Em 22/02/2025 o fator
// chegou a 10000 e reiniciou em 1000 (regra FEBRABAN), daí o ciclo de 9000.
function fatorVencimento(dataISO) {
  const base = Date.UTC(1997, 9, 7);
  const [a, m, d] = dataISO.split('-').map(Number);
  const dias = Math.round((Date.UTC(a, m - 1, d) - base) / 86400000);
  if (dias < 1000) throw new Error('Vencimento anterior ao suportado');
  if (dias < 10000) return String(dias).padStart(4, '0');
  return String(((dias - 10000) % 9000) + 1000).padStart(4, '0');
}

function pad(n, tam) {
  return String(n).replace(/\D/g, '').padStart(tam, '0').slice(-tam);
}

/**
 * Gera código de barras e linha digitável.
 * campoLivre (25): carteira(2) + nossoNumero(11) + agencia(4) + conta(7) + '0'
 */
function gerarCodigos({ banco = '999', valorCentavos, vencimento, nossoNumero, agencia, conta, carteira }) {
  const fator = fatorVencimento(vencimento);
  const valor = pad(valorCentavos, 10);
  const campoLivre = pad(carteira, 2) + pad(nossoNumero, 11) + pad(agencia, 4) + pad(conta, 7) + '0';
  const semDv = pad(banco, 3) + '9' + fator + valor + campoLivre;
  const dvGeral = mod11Barras(semDv);
  const codigoBarras = semDv.slice(0, 4) + dvGeral + semDv.slice(4);

  const c1 = codigoBarras.slice(0, 4) + campoLivre.slice(0, 5);
  const c2 = campoLivre.slice(5, 15);
  const c3 = campoLivre.slice(15, 25);
  const campo1 = c1 + mod10(c1);
  const campo2 = c2 + mod10(c2);
  const campo3 = c3 + mod10(c3);
  const linhaDigitavel = campo1 + campo2 + campo3 + dvGeral + fator + valor;
  const linhaFormatada =
    `${campo1.slice(0, 5)}.${campo1.slice(5)} ${campo2.slice(0, 5)}.${campo2.slice(5)} ` +
    `${campo3.slice(0, 5)}.${campo3.slice(5)} ${dvGeral} ${fator}${valor}`;

  return { codigoBarras, linhaDigitavel, linhaFormatada };
}

// Valida uma linha digitável de 47 dígitos (útil para testar o outro lado).
function validarLinhaDigitavel(linha) {
  const l = String(linha).replace(/\D/g, '');
  if (l.length !== 47) return { valida: false, motivo: 'A linha deve ter 47 dígitos' };
  const campos = [l.slice(0, 10), l.slice(10, 21), l.slice(21, 32)];
  for (let i = 0; i < 3; i++) {
    const c = campos[i];
    if (mod10(c.slice(0, -1)) !== c.slice(-1)) return { valida: false, motivo: `DV do campo ${i + 1} inválido` };
  }
  const barras = l.slice(0, 4) + l[32] + l.slice(33, 47) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31);
  if (mod11Barras(barras.slice(0, 4) + barras.slice(5)) !== barras[4]) {
    return { valida: false, motivo: 'DV geral inválido' };
  }
  return { valida: true, codigo_barras: barras };
}

// Intercalado 2 de 5 em SVG (padrão do código de barras de boletos).
function barrasSVG(codigo, altura = 50) {
  const pad = { 0: 'nnwwn', 1: 'wnnnw', 2: 'nwnnw', 3: 'wwnnn', 4: 'nnwnw', 5: 'wnwnn', 6: 'nwwnn', 7: 'nnnww', 8: 'wnnwn', 9: 'nwnwn' };
  const N = 1, W = 3;
  const seq = ['n', 'n', 'n', 'n']; // start: barra, espaço, barra, espaço
  for (let i = 0; i < codigo.length; i += 2) {
    const b = pad[codigo[i]], e = pad[codigo[i + 1]];
    for (let k = 0; k < 5; k++) seq.push(b[k], e[k]);
  }
  seq.push('w', 'n', 'n'); // stop
  let x = 0;
  let rects = '';
  seq.forEach((t, i) => {
    const w = t === 'w' ? W : N;
    if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${w}" height="${altura}"/>`;
    x += w;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x} ${altura}" width="${x * 1.1}" height="${altura}" preserveAspectRatio="none" fill="#000">${rects}</svg>`;
}

// ---- Pix copia-e-cola de teste (formato EMV válido, chave inexistente) ----
function crc16(str) {
  let crc = 0xffff;
  for (const ch of Buffer.from(str, 'utf8')) {
    crc ^= ch << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
function emv(id, valor) {
  return id + String(valor.length).padStart(2, '0') + valor;
}
function pixCopiaECola({ valorCentavos, txid }) {
  const conta = emv('00', 'br.gov.bcb.pix') + emv('01', 'teste@erp-fake.invalid');
  let payload =
    emv('00', '01') +
    emv('26', conta) +
    emv('52', '0000') +
    emv('53', '986') +
    emv('54', (valorCentavos / 100).toFixed(2)) +
    emv('58', 'BR') +
    emv('59', 'TESTE SEM VALOR') +
    emv('60', 'FORTALEZA') +
    emv('62', emv('05', txid.replace(/[^A-Za-z0-9]/g, '').slice(0, 25))) +
    '6304';
  return payload + crc16(payload);
}

// ---- Documentos fictícios com DV válido (para dados de teste) ----
function cpfFake() {
  const n = Array.from({ length: 9 }, () => crypto.randomInt(10));
  for (const tam of [9, 10]) {
    let s = 0;
    for (let i = 0; i < tam; i++) s += n[i] * (tam + 1 - i);
    const r = (s * 10) % 11;
    n.push(r === 10 ? 0 : r);
  }
  return n.join('');
}
function cnpjFake() {
  const n = [...Array.from({ length: 8 }, () => crypto.randomInt(10)), 0, 0, 0, 1];
  for (const pesos of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const s = pesos.reduce((acc, p, i) => acc + p * n[i], 0);
    const r = s % 11;
    n.push(r < 2 ? 0 : 11 - r);
  }
  return n.join('');
}

module.exports = { gerarCodigos, validarLinhaDigitavel, barrasSVG, pixCopiaECola, fatorVencimento, cpfFake, cnpjFake };
