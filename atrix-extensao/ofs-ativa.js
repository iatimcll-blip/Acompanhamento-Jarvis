/* Entra na página do OFS antes do código dela, só enquanto o botão OFS do Jarvis atualiza (ver ofs.js).
   Com a aba escondida o Chrome não chama requestAnimationFrame; aqui um relógio faz esse papel.
   Com a aba visível nada muda. */
(function () {
  if (window.__jofsAtiva) return;
  window.__jofsAtiva = true;
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = f => (document.hidden ? -setTimeout(() => f(performance.now()), 16) : raf(f));
  window.cancelAnimationFrame = id => (id < 0 ? clearTimeout(-id) : caf(id));
})();
