// Aparência (Ajustes): "classico" é o visual de antes da identidade de recorte; o padrão é "novo". Decidida aqui para não piscar.
(function () {
    var raiz = document.documentElement, aparencia = 'novo';
    try { if (localStorage.getItem('jukebox:aparencia') === 'classico') aparencia = 'classico'; } catch (e) { /* sem armazenamento: novo */ }
    if (new URLSearchParams(location.search).get('casca') === '1') raiz.dataset.casca = '1';
    raiz.dataset.aparencia = aparencia;
    (aparencia === 'classico' ? ['./estilo-base-classico.css', 'style-classico.css'] : ['./vendor/mesa-core/estilo-base.css', 'style.css'])
        .forEach(function (href) { document.write('<link rel="stylesheet" href="' + href + '">'); });
})();
