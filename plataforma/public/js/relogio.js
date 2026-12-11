// Relógio da aplicação. Em produção é sempre o relógio real. No MVP, a gaveta
// "Simulação" pode adiantá-lo (forçar um turno) e acelerá-lo (velocidade),
// para testar a discagem a qualquer hora. Todas as datas de negócio usam agora().

import { TURNO } from './config.js';
import { emissor, emHorario, MIN } from './util.js';

const CHAVE = 'dpl:relogio';
const eventos = emissor();
const REAL = { base: null, marco: null, velocidade: 1, turnoForcado: null };

// base = instante simulado no momento "marco" (relógio real). base null = relógio real.
let estado = carregar();
let travado = false;

// Modo produção: relógio real sempre (a simulação não vale, nem a de outra aba).
export function fixarRelogioReal() {
  travado = true;
  estado = { ...REAL };
}

function carregar() {
  try {
    const salvo = JSON.parse(localStorage.getItem(CHAVE) || 'null');
    if (salvo && typeof salvo.velocidade === 'number') return salvo;
  } catch { /* ignora */ }
  return { ...REAL };
}

function salvar() {
  try { localStorage.setItem(CHAVE, JSON.stringify(estado)); } catch { /* ignora */ }
  eventos.emit('mudou', { ...estado });
}

export function agora() {
  if (estado.base === null) return Date.now();
  return estado.base + (Date.now() - estado.marco) * estado.velocidade;
}

export const velocidade = () => estado.velocidade;
export const simulado = () => estado.base !== null;
export const turnoForcado = () => estado.turnoForcado;
export const aoMudar = (fn) => eventos.on('mudou', fn);

export function definirVelocidade(v) {
  if (travado) return;
  const atual = agora();
  const nova = Math.max(1, Number(v) || 1);
  if (nova === 1 && !estado.turnoForcado && Math.abs(atual - Date.now()) < 2000) {
    estado = { ...REAL };
  } else {
    estado.base = atual;
    estado.marco = Date.now();
    estado.velocidade = nova;
  }
  salvar();
}

// Leva o relógio para o início de um turno de hoje (+5 min). Sem código, volta ao relógio real.
export function forcarTurno(codigo) {
  if (travado) return;
  const turno = codigo && TURNO[codigo];
  if (!turno) {
    estado = { ...REAL };
  } else {
    estado.base = emHorario(Date.now(), turno.inicio) + 5 * MIN;
    estado.marco = Date.now();
    estado.turnoForcado = codigo;
  }
  salvar();
}

// Espera um tempo "de negócio" (ms simulados), encurtado pela velocidade.
export function esperarSimulado(msSimulados) {
  return new Promise((r) => setTimeout(r, Math.max(0, msSimulados / estado.velocidade)));
}

export const paraReal = (msSimulados) => msSimulados / estado.velocidade;

// Outra aba mudou o relógio.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === CHAVE && !travado) {
      estado = carregar();
      eventos.emit('mudou', { ...estado });
    }
  });
}
