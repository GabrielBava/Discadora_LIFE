// Turnos de discagem e janelas por DDD.
// O MVP assume o navegador no horário de Brasília (como os SDRs). A hora local
// do DDD é a hora de Brasília ajustada pelo fuso do estado.

import { TURNOS, DDDS, FUSO_BRASILIA } from '../config.js';
import { hhmmParaMin, minutosDoDia, emHorario, somarDias } from '../util.js';

export function turnoDe(ms, turnos = TURNOS) {
  const m = minutosDoDia(ms);
  return turnos.find((t) => m >= hhmmParaMin(t.inicio) && m < hhmmParaMin(t.fim)) || null;
}

// Minutos do dia na hora local do DDD.
export function minutosLocaisDDD(ms, ddd) {
  const fuso = DDDS[ddd]?.[1] ?? FUSO_BRASILIA;
  return (minutosDoDia(ms) + (fuso - FUSO_BRASILIA) + 1440) % 1440;
}

export function horaLocalDDD(ms, ddd) {
  return Math.floor(minutosLocaisDDD(ms, ddd) / 60);
}

export function textoHoraLocal(ms, ddd) {
  const m = minutosLocaisDDD(ms, ddd);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Janela do DDD: padrão da configuração, com exceções por DDD.
export function janelaDDD(ddd, config) {
  const padrao = config?.janelas_ddd || { inicio: '08:00', fim: '20:00', excecoes: {} };
  const excecao = padrao.excecoes?.[ddd];
  return {
    inicio: excecao?.inicio || padrao.inicio,
    fim: excecao?.fim || padrao.fim,
    ativo: excecao?.ativo !== false,
  };
}

export function dentroDaJanela(ms, ddd, config) {
  const j = janelaDDD(ddd, config);
  if (!j.ativo) return false;
  const m = minutosLocaisDDD(ms, ddd);
  return m >= hhmmParaMin(j.inicio) && m < hhmmParaMin(j.fim);
}

// Início do próximo turno habilitado (hoje ou amanhã).
export function proximoInicioDeTurno(ms, habilitados = TURNOS.map((t) => t.codigo)) {
  const candidatos = [];
  for (const dia of [0, 1]) {
    const base = somarDias(ms, dia);
    for (const t of TURNOS) {
      if (!habilitados.includes(t.codigo)) continue;
      const inicio = emHorario(base, t.inicio);
      if (inicio > ms) candidatos.push(inicio);
    }
  }
  return candidatos.length ? Math.min(...candidatos) : null;
}
