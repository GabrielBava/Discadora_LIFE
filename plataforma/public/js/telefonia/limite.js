// Rate limit no navegador (janela deslizante de 1 minuto, mais conservadora que
// a janela fixa da Api4Com). Usa o relógio real: é limite de API, não de negócio.
// O backend repete a conferência (privado.consumir_limite) e a Api4Com devolve 429.

import { LIMITES_API4COM } from '../config.js';

export function criarLimitador(regras = LIMITES_API4COM, relogio = () => Date.now()) {
  const usos = new Map();
  const bloqueios = new Map();

  function vivos(rota) {
    const t = relogio();
    const lista = (usos.get(rota) || []).filter((x) => x > t - 60000);
    usos.set(rota, lista);
    return lista;
  }

  return {
    consumir(rota) {
      const t = relogio();
      const ate = bloqueios.get(rota) || 0;
      if (ate > t) return { ok: false, esperaMs: ate - t };
      const lista = vivos(rota);
      const limite = regras[rota] ?? 60;
      if (lista.length >= limite) return { ok: false, esperaMs: lista[0] + 60000 - t };
      lista.push(t);
      return { ok: true, restante: limite - lista.length };
    },
    uso(rota) {
      return { usados: vivos(rota).length, limite: regras[rota] ?? 60, bloqueadoAte: bloqueios.get(rota) || null };
    },
    // Depois de um 429: respeita o RateLimit-Reset.
    bloquear(rota, segundos) {
      bloqueios.set(rota, relogio() + Math.max(1, segundos) * 1000);
    },
  };
}
