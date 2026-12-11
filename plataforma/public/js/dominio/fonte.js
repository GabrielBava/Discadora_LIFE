// Fonte do lead: de onde ele veio. Sai da base a que pertence.
//   Dashy     base de origem 'crm' (importada da leitura do Dashy)
//   Planilha  base de origem 'arquivo' (importação por planilha)
//   Avulsa    base de origem 'manual' (número digitado na discagem manual)
// Para filtrar e para a fila da operação, Planilha e Avulsa formam o grupo
// "Bases"; o Dashy é o outro grupo.

export const FONTES = {
  dashy: { rotulo: 'Dashy', grupo: 'dashy', classe: 'fonte-dashy' },
  planilha: { rotulo: 'Planilha', grupo: 'bases', classe: 'fonte-base' },
  avulsa: { rotulo: 'Avulsa', grupo: 'bases', classe: 'fonte-base' },
};

export const GRUPOS_FONTE = {
  dashy: { rotulo: 'Dashy', dica: 'Leads importados da leitura do Dashy' },
  bases: { rotulo: 'Bases', dica: 'Leads das bases importadas por planilha (e números avulsos)' },
};

export function fonteDaBase(base) {
  if (base?.origem === 'crm') return 'dashy';
  if (base?.origem === 'manual') return 'avulsa';
  return 'planilha';
}

export function fonteDoLead(lead, basesPorId) {
  if (lead?.dashy_id) return 'dashy';
  return fonteDaBase(basesPorId?.get(lead?.base_id));
}

export const grupoDaFonte = (fonte) => FONTES[fonte]?.grupo || 'bases';

export const grupoDoLead = (lead, basesPorId) => grupoDaFonte(fonteDoLead(lead, basesPorId));

export function normalizarGrupo(valor) {
  return valor === 'dashy' ? 'dashy' : valor === 'bases' ? 'bases' : '';
}
