// --------------------------------------------------
// 🛡️ RATE LIMITER — protección contra spam/flood
// Almacenado en memoria (no persiste reinicios, no necesario)
// --------------------------------------------------

const ventanas = new Map();

/**
 * Chequea si un teléfono está bloqueado por exceso de mensajes.
 * Si supera el límite, devuelve true (silencio total).
 *
 * @param {string} telefono
 * @param {object} opciones
 * @param {number} opciones.maxMensajes  - máximo de mensajes en la ventana (default: 10)
 * @param {number} opciones.ventanaMs    - duración de la ventana en ms (default: 60000 = 1 min)
 * @returns {boolean} true si debe ser bloqueado
 */
export const estaBloqueado = (telefono, {
  maxMensajes = 10,
  ventanaMs = 60_000
} = {}) => {
  const ahora = Date.now();
  const registro = ventanas.get(telefono) || { count: 0, desde: ahora };

  // Resetear ventana si ya pasó el tiempo
  if (ahora - registro.desde > ventanaMs) {
    registro.count = 0;
    registro.desde = ahora;
  }

  registro.count++;
  ventanas.set(telefono, registro);

  return registro.count > maxMensajes;
};

// --------------------------------------------------
// MUTEX por usuario — evita race conditions en audios simultáneos
// Impide que dos audios del mismo usuario se procesen en paralelo
// --------------------------------------------------

const procesando = new Set();

/**
 * Intenta adquirir el mutex para un teléfono.
 * @returns {boolean} true si lo adquirió, false si ya estaba ocupado
 */
export const adquirirMutex = (telefono) => {
  if (procesando.has(telefono)) return false;
  procesando.add(telefono);
  return true;
};

/**
 * Libera el mutex de un teléfono.
 * Siempre llamar en el bloque finally del audioFlow.
 */
export const liberarMutex = (telefono) => {
  procesando.delete(telefono);
};