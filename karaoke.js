// Resaltado tipo karaoke: mientras la voz lee, se ilumina la palabra que
// va diciendo y las ya dichas quedan marcadas, como las letras de una
// canción en Spotify.
//
// Cómo sabe por dónde va:
//   - Audio mp3 (voz preparada del día, o Fish Audio): el mp3 no trae
//     marcas de tiempo por palabra, así que se estima. Se reparte la
//     duración del audio entre las palabras según su largo, y se les
//     suma una pausa a las que terminan en coma o en punto, que es donde
//     la voz se detiene. Se reajusta en cada fotograma con el tiempo real
//     del audio, así que si el audio se pausa o se adelanta, el resaltado
//     lo sigue.
//   - Voz del sistema: el navegador avisa palabra por palabra
//     (onboundary). Si en algún dispositivo no avisa, se estima por
//     tiempo igual que arriba.
//   - Cuando le toca a uno (respuestas, repetir la antífona), se marcan
//     las palabras que el reconocimiento de voz ya le oyó decir.
//
// Lo que se lee en voz alta no siempre es idéntico a lo que se ve (las
// citas bíblicas se muestran pero no se leen), así que cada trozo que se
// lee se alinea con las palabras de la pantalla buscándolas en orden.

(function () {
  'use strict';

  let contenedor = null;
  let palabras = [];      // [{ span, norm, peso }]
  let cursor = 0;         // hasta dónde se alineó el último trozo
  let animacion = null;
  let ronda = 0;          // cada seguimiento nuevo invalida los anteriores
  let actualIdx = -1;

  function normalizar(texto) {
    return String(texto || '')
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9ñ]/g, '');
  }

  // Cuánto "pesa" una palabra en tiempo: sus letras, más un respiro si
  // termina en signo de pausa.
  function pesoDe(token) {
    let peso = normalizar(token).length + 1.5;
    if (/[.!?…:;][)\]"'»”’]*$/.test(token)) peso += 9;
    else if (/,[)\]"'»”’]*$/.test(token)) peso += 4;
    return peso;
  }

  // Convierte el texto del paso en palabras que se pueden iluminar. Los
  // espacios y saltos de línea se dejan como texto normal, así el diseño
  // (verso bajo verso) no cambia.
  function pintar(elemento, texto) {
    detener();
    contenedor = elemento;
    palabras = [];
    cursor = 0;
    actualIdx = -1;

    elemento.textContent = '';
    elemento.classList.add('karaoke');
    const trozos = String(texto || '').split(/(\s+)/);
    const frag = document.createDocumentFragment();

    for (const t of trozos) {
      if (!t) continue;
      if (/^\s+$/.test(t)) { frag.appendChild(document.createTextNode(t)); continue; }
      const span = document.createElement('span');
      span.className = 'kp';
      span.textContent = t;
      frag.appendChild(span);
      const norm = normalizar(t);
      if (norm) palabras.push({ span: span, norm: norm, peso: pesoDe(t) });
    }
    elemento.appendChild(frag);
  }

  function apagar(elemento) {
    detener();
    if (elemento) elemento.classList.remove('karaoke');
    contenedor = null;
    palabras = [];
  }

  // Qué palabras de la pantalla corresponden a un trozo que se va a leer.
  // Devuelve { ini, fin } (fin excluido) o null si no se pudo alinear.
  function rangoDe(textoTrozo) {
    const dichas = String(textoTrozo || '').split(/\s+/).map(normalizar).filter(Boolean);
    if (!dichas.length || !palabras.length) return null;

    let ini = -1;
    let fin = -1;
    let c = cursor;
    for (const d of dichas) {
      // Se busca un poco más adelante por si en pantalla hay palabras
      // que no se leen (una cita, un número de versículo).
      const limite = Math.min(palabras.length, c + 14);
      for (let j = c; j < limite; j++) {
        if (palabras[j].norm === d) {
          if (ini < 0) ini = j;
          fin = j + 1;
          c = j + 1;
          break;
        }
      }
    }
    if (ini < 0) return null;
    cursor = fin;
    return { ini: ini, fin: fin };
  }

  function marcar(idx, rango) {
    if (!palabras.length) return;
    if (idx === actualIdx) return;
    const tope = rango ? rango.fin : palabras.length;
    const base = rango ? rango.ini : 0;
    for (let j = base; j < tope; j++) {
      const s = palabras[j].span;
      s.classList.toggle('kp-dicha', j < idx);
      s.classList.toggle('kp-actual', j === idx);
    }
    // Todo lo anterior al trozo ya se dijo.
    for (let j = 0; j < base; j++) {
      palabras[j].span.classList.add('kp-dicha');
      palabras[j].span.classList.remove('kp-actual');
    }
    const antes = actualIdx >= 0 && palabras[actualIdx] ? palabras[actualIdx].span : null;
    actualIdx = idx;
    const ahora = palabras[idx] ? palabras[idx].span : null;
    // En textos largos (un salmo entero) la pantalla acompaña a la voz:
    // solo cuando la palabra cambia de renglón, para que no tiemble.
    if (ahora && (!antes || antes.offsetTop !== ahora.offsetTop)) {
      try { ahora.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* nada */ }
    }
  }

  // Dentro de un rango, qué palabra toca si ya pasó esta fracción (0..1)
  // del audio.
  function palabraEnFraccion(rango, fraccion) {
    let total = 0;
    for (let j = rango.ini; j < rango.fin; j++) total += palabras[j].peso;
    let objetivo = total * Math.max(0, Math.min(1, fraccion));
    for (let j = rango.ini; j < rango.fin; j++) {
      objetivo -= palabras[j].peso;
      if (objetivo < 0) return j;
    }
    return rango.fin - 1;
  }

  function detener() {
    ronda++;
    if (animacion) cancelAnimationFrame(animacion);
    animacion = null;
  }

  // Sigue un mp3 que está sonando por el Reproductor.
  function seguirAudio(rango) {
    detener();
    if (!rango || !palabras.length) return;
    const mia = ronda;
    // Un pelín adelantado: se ve más natural que ir detrás de la voz.
    const ADELANTO = 0.12;
    function cuadro() {
      if (mia !== ronda) return;
      const p = window.Reproductor && window.Reproductor.progreso();
      if (p) marcar(palabraEnFraccion(rango, (p.actual + ADELANTO) / p.duracion), rango);
      animacion = requestAnimationFrame(cuadro);
    }
    animacion = requestAnimationFrame(cuadro);
  }

  // Sigue por tiempo cuando no hay audio que mirar (voz del sistema que
  // no avisa por dónde va). Se cancela sola si llegan avisos reales.
  function seguirPorTiempo(rango, segundos) {
    detener();
    if (!rango || !palabras.length || !(segundos > 0)) return;
    const mia = ronda;
    const inicio = performance.now();
    function cuadro() {
      if (mia !== ronda) return;
      const f = (performance.now() - inicio) / 1000 / segundos;
      marcar(palabraEnFraccion(rango, f), rango);
      if (f < 1) animacion = requestAnimationFrame(cuadro);
      else animacion = null;
    }
    animacion = requestAnimationFrame(cuadro);
  }

  // La voz del sistema avisó que va en este carácter del trozo.
  function enCaracter(rango, textoTrozo, charIndex) {
    detener();
    if (!rango) return;
    const antes = String(textoTrozo || '').slice(0, charIndex);
    const n = antes.split(/\s+/).map(normalizar).filter(Boolean).length;
    marcar(Math.min(rango.fin - 1, rango.ini + n), rango);
  }

  function completar(rango) {
    detener();
    if (!rango) return;
    for (let j = 0; j < rango.fin && j < palabras.length; j++) {
      palabras[j].span.classList.add('kp-dicha');
      palabras[j].span.classList.remove('kp-actual');
    }
    actualIdx = -1;
  }

  // Cuando le toca a uno: se marcan las palabras que el reconocedor ya
  // oyó, en orden, tolerando las casi iguales ("misericordias").
  function marcarOidas(oido, parecidas) {
    if (!palabras.length) return;
    const dichas = String(oido || '').split(/\s+/).map(normalizar).filter(Boolean);
    let c = 0;
    for (const d of dichas) {
      const limite = Math.min(palabras.length, c + 4);
      for (let j = c; j < limite; j++) {
        const p = palabras[j].norm;
        if (p === d || (parecidas && parecidas(p, d))) {
          for (let k = c; k <= j; k++) palabras[k].span.classList.add('kp-dicha');
          c = j + 1;
          break;
        }
      }
    }
  }

  function reiniciar() {
    detener();
    cursor = 0;
    actualIdx = -1;
    for (const p of palabras) p.span.classList.remove('kp-dicha', 'kp-actual');
  }

  window.Karaoke = {
    pintar, apagar, rangoDe, seguirAudio, seguirPorTiempo, enCaracter,
    completar, marcarOidas, reiniciar, detener
  };
})();
