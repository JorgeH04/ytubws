import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';

const execFileAsync = promisify(execFile);

// --------------------------------------------------
// REGEX para detectar URLs de YouTube
// Soporta: youtube.com/watch?v=..., youtu.be/..., youtube.com/shorts/...
// --------------------------------------------------
export const YOUTUBE_REGEX =
/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/;/**
 * Extrae el ID de un video de YouTube desde una URL.
 * @param {string} texto
 * @returns {string|null} 
 */
export const extraerIdYoutube = (texto) => {
  const match = texto.match(YOUTUBE_REGEX);
  return match ? match[1] : null;
};

/**
 * Extrae la URL limpia de YouTube desde un texto.
 * @param {string} texto
 * @returns {string|null}
 */
export const extraerUrlYoutube = (texto) => {
  const match = texto.match(YOUTUBE_REGEX);
  return match ? match[0] : null;
};

// --------------------------------------------------
// OBTENER DURACIÓN DEL VIDEO (en minutos) sin descargarlo
// Usa yt-dlp con --dump-json para obtener metadata
// --------------------------------------------------
export const obtenerDuracionYoutube = async (url) => {
  try {
    const { stdout } = await execFileAsync('yt-dlp', [
      '--dump-json',
      '--no-playlist',
      url
    ]);
    const info = JSON.parse(stdout);
    const duracionSeg = info.duration ?? 0;
    return duracionSeg / 60; // devuelve minutos
  } catch (err) {
    console.error('⚠️ Error obteniendo duración de YouTube:', err.message);
    return null;
  }
};

// --------------------------------------------------
// DESCARGAR AUDIO DE YOUTUBE
// Usa yt-dlp para extraer solo el audio en formato mp3
// Devuelve la ruta al archivo temporal
// --------------------------------------------------
export const descargarAudioYoutube = async (url, videoId) => {
  const tempPath = path.resolve(`./temp_yt_${videoId}.mp3`);

  // Si ya existe de una ejecución anterior, borrarlo
  if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);

  await execFileAsync('yt-dlp', [
    '--no-playlist',
    '--extract-audio',
    '--audio-format', 'mp3',
    '--audio-quality', '0',
    '--output', tempPath,
    url
  ]);

  if (!fs.existsSync(tempPath)) {
    throw new Error('yt-dlp no generó el archivo de audio esperado');
  }

  return tempPath;
};