// Ícones em SVG (traço de 2px, 24×24). Desenho próprio, sem dependências.

import { cru } from '../util.js';

const D = {
  play: '<path d="M7 4.5v15l12.5-7.5z"/>',
  pausa: '<path d="M8.5 5v14M15.5 5v14"/>',
  fone: '<path d="M5 4h3.5l2 5-2.3 1.4a11 11 0 0 0 5.4 5.4L15 13.5l5 2V19a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  desligar: '<path d="M3.5 14.5c4.7-4.7 12.3-4.7 17 0l-2.2 2.2-3.3-1.6.3-2.4a9 9 0 0 0-6.6 0l.3 2.4-3.3 1.6z"/>',
  usuario: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  usuarios: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
  grafico: '<path d="M3 20h18M6.5 16v-5M11.5 16V6M16.5 16v-8"/>',
  painel: '<rect x="3" y="3" width="8" height="9" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="14" width="8" height="7" rx="1.5"/>',
  lista: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  upload: '<path d="M12 15V3.5M7 8.5l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  download: '<path d="M12 3.5V15M7 10l5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  mensagem: '<path d="M20.5 12a8.5 8.5 0 0 1-12.6 7.4L3.5 20.5l1.1-4.3A8.5 8.5 0 1 1 20.5 12z"/>',
  engrenagem: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  moeda: '<circle cx="12" cy="12" r="9"/><path d="M14.6 9.4c-.5-.9-1.5-1.4-2.6-1.4-1.4 0-2.5.8-2.5 2s1.1 1.7 2.5 2 2.5.8 2.5 2-1.1 2-2.5 2c-1.1 0-2.1-.5-2.6-1.4M12 6.5V8M12 16v1.5"/>',
  pulso: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  sinal: '<path d="M4.5 20v-3M9.5 20v-7M14.5 20V9M19.5 20V4"/>',
  grade: '<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><rect x="13.5" y="13.5" width="7" height="7" rx="1"/>',
  ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  alerta: '<path d="M12 3.8L2.8 19.8h18.4z"/><path d="M12 10v4.2M12 17h.01"/>',
  critico: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.3h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.7h.01"/>',
  relogio: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendario: '<rect x="3.5" y="5" width="17" height="16" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  busca: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  sair: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/>',
  headset: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>',
  semRede: '<path d="M3 3l18 18M8.6 16.4a5 5 0 0 1 6.8 0M5.2 13a9.8 9.8 0 0 1 4.6-2.6M18.8 13a9.8 9.8 0 0 0-2.3-1.7M2 8.8a14.7 14.7 0 0 1 4.3-2.7M22 8.8A14.7 14.7 0 0 0 11 5M12 20h.01"/>',
  atualizar: '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6L20.5 8.5M20.5 3.5v5h-5"/>',
  ajustes: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  tabela: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 10h17M3.5 14.8h17M9.5 4.5v15"/>',
  mais: '<path d="M12 5v14M5 12h14"/>',
  cadeado: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  bandeira: '<path d="M5.5 21V4M5.5 4h11l-2 4 2 4h-11"/>',
  microfone: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  microfoneMudo: '<path d="M15 9.5V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.6 2.5M5 11a7 7 0 0 0 11.3 5.5M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18"/>',
  transferir: '<path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5"/>',
  teclado: '<circle cx="6" cy="5" r="1.2"/><circle cx="12" cy="5" r="1.2"/><circle cx="18" cy="5" r="1.2"/><circle cx="6" cy="11" r="1.2"/><circle cx="12" cy="11" r="1.2"/><circle cx="18" cy="11" r="1.2"/><circle cx="6" cy="17" r="1.2"/><circle cx="12" cy="17" r="1.2"/><circle cx="18" cy="17" r="1.2"/><circle cx="12" cy="22" r="1"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>',
  raio: '<path d="M13 2.5L4.5 14H11l-1 7.5L19.5 10H13z"/>',
  megafone: '<path d="M3.5 10v4a1 1 0 0 0 1 1h2.5l6.5 4.5v-15L7 9H4.5a1 1 0 0 0-1 1z"/><path d="M17 8.5a5 5 0 0 1 0 7"/>',
  camadas: '<path d="M12 3.5l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  enviar: '<path d="M21 3L10 14M21 3l-6.5 18-4.5-7-7-4.5z"/>',
  desfazer: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  copiar: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4.5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>',
  seta: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  sobe: '<path d="M12 19V5.5M6.5 11l5.5-5.5 5.5 5.5"/>',
  desce: '<path d="M12 5v13.5M6.5 13l5.5 5.5 5.5-5.5"/>',
  fechamento: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.8h6V4M9 13l2 2 4-4"/>',
  banco: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  arquivo: '<path d="M14 3H6.5A2.5 2.5 0 0 0 4 5.5v13A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V9z"/><path d="M14 3v6h6M8 13h8M8 17h8"/>',
  caixaPostal: '<circle cx="6.5" cy="12" r="3.5"/><circle cx="17.5" cy="12" r="3.5"/><path d="M6.5 15.5h11"/>',
  baixo: '<path d="M6 9l6 6 6-6"/>',
  alvo: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  escudo: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  lupa: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M11 8v6M8 11h6"/>',
  ramal: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M11 18h2"/>',
  turno: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  sino: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  integracao: '<path d="M9 3.5v4M15 3.5v4M6.5 7.5h11V11a5.5 5.5 0 0 1-11 0zM12 16.5v4"/>',
  dashy: '<path d="M5 20v-6M12 20v-10M19 20V4"/>',
  laboratorio: '<path d="M9 3h6M10 3v6l-5.5 9.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3"/><path d="M7.5 15h9"/>',
};

export function icone(nome, classe = '') {
  return cru(`<svg class="ico ${classe}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${D[nome] || D.info}</svg>`);
}

// Coração Life (mesmo desenho do painel da extensão).
export function coracao(id = 'clipLifeApp') {
  return cru(`<svg viewBox="0 0 141.8 136.8" aria-hidden="true" focusable="false"><defs><clipPath id="${id}"><path d="M38.1,0 L42.6,0.6 L46.7,1.6 L51.2,3.2 L55.1,5.4 L59.5,8.6 L63.1,12.1 L65.5,15.1 L68,19.1 L69.3,21.8 L70.6,25.2 L71.7,29.8 L72.1,32.9 L72.2,64.5 L103.6,64.7 L109.6,64.9 L114.3,65.7 L118,66.8 L121.1,68 L125.3,70.4 L130,74 L133.3,77.4 L136.7,82.1 L139.1,86.8 L140.3,90.1 L141.1,93.1 L141.8,98.1 L141.8,103.4 L141.4,106.8 L140.9,109.2 L139.2,114.5 L137.2,118.6 L134.4,122.8 L130.6,127 L126.7,130.2 L123.2,132.3 L118.4,134.6 L113.7,136 L107.5,136.8 L7.6,136.8 L6,136.5 L4.5,135.8 L3,134.8 L1.9,133.8 L0.6,131.6 L0,128.8 L0,35 L0.6,29.4 L1.3,26.4 L2.2,23.6 L3.1,21.4 L5.2,17.4 L8.7,12.6 L12.6,8.7 L17.1,5.4 L22.2,2.8 L25.5,1.6 L28.1,0.9 L34.1,0Z"/></clipPath></defs><g clip-path="url(#${id})"><rect class="base" width="141.8" height="136.8"/><path fill="#D7523A" stroke="#D7523A" d="M-30.2,50 L-0.5,20.2 L29.4,50 L-0.5,79.8Z"/><path fill="#C73C39" stroke="#C73C39" d="M-0.5,20.2 L29.4,-9.7 L59.2,20.2 L29.4,50Z"/><path fill="#C0333E" stroke="#C0333E" d="M29.4,-9.7 L59.2,-39.5 L89,-9.7 L59.2,20.2Z"/><path fill="#F27434" stroke="#F27434" d="M-30.2,109.6 L-0.5,79.8 L29.4,109.6 L-0.5,139.3Z"/><path fill="#E55E3A" stroke="#E55E3A" d="M-0.5,79.8 L29.4,50 L59.2,79.8 L29.4,109.6Z"/><path fill="#D7523A" stroke="#D7523A" d="M29.4,50 L59.2,20.2 L89,50 L59.2,79.8Z"/><path fill="#C73C39" stroke="#C73C39" d="M59.2,20.2 L89,-9.7 L118.8,20.2 L89,50Z"/><path fill="#F78F40" stroke="#F78F40" d="M-0.5,139.3 L29.4,109.6 L59.2,139.3 L29.4,169.2Z"/><path fill="#F27434" stroke="#F27434" d="M29.4,109.6 L59.2,79.8 L89,109.6 L59.2,139.3Z"/><path fill="#E55E3A" stroke="#E55E3A" d="M59.2,79.8 L89,50 L118.8,79.8 L89,109.6Z"/><path fill="#D7523A" stroke="#D7523A" d="M89,50 L118.8,20.2 L148.6,50 L118.8,79.8Z"/><path fill="#F78F40" stroke="#F78F40" d="M59.2,139.3 L89,109.6 L118.8,139.3 L89,169.2Z"/><path fill="#F27434" stroke="#F27434" d="M89,109.6 L118.8,79.8 L148.6,109.6 L118.8,139.3Z"/><path fill="#E55E3A" stroke="#E55E3A" d="M118.8,79.8 L148.6,50 L178.4,79.8 L148.6,109.6Z"/></g></svg>`);
}
