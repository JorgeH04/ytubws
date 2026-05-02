import { addKeyword } from '@builderbot/bot';
import fs from 'fs';
import FormData from 'form-data';
import axios from 'axios';
import Audio from '../models/audio.js';
import Usuario, { PLANES } from '../models/usuario.js'; 
import { config } from '../config/index.js';
import { crearLinkPago } from '../utils/mercadopago.js';
import { adquirirMutex, liberarMutex } from '../utils/rateLimiter.js';
import {
  extraerIdYoutube, 
  extraerUrlYoutube,
  obtenerDuracionYoutube,
  descargarAudioYoutube
} from '../utils/youtube.js';

// --------------------------------------------------
// LÍMITES DE YOUTUBE
// --------------------------------------------------
const MAX_MIN_YOUTUBE = 20;    // máximo 20 minutos por video
const PLAN_REQUERIDO  = 'pro'; // solo Plan Pro

// --------------------------------------------------
// HELPER: chequear si el teléfono es VIP
// --------------------------------------------------
const esVIP = (telefono) => {
  const vip = (process.env.NUMEROS_VIP || '').split(',').map(n => n.trim()).filter(Boolean);
  return vip.includes(telefono);
};

// --------------------------------------------------
// TRANSCRIBIR CON WHISPER (idéntico a audioFlow)
// --------------------------------------------------
const transcribirArchivo = async (filePath, filename = 'audio.mp3') => {
  const formData = new FormData();
  formData.append('file', fs.createReadStream(filePath), {
    filename,
    contentType: 'audio/mpeg'
  });
  formData.append('model', 'whisper-1');
  formData.append('prompt', 'Transcripción en español rioplatense argentino. El audio puede contener lunfardo, nombres propios y términos coloquiales.');

  const response = await axios.post(
    'https://api.openai.com/v1/audio/transcriptions',
    formData,
    { headers: { ...formData.getHeaders(), Authorization: `Bearer ${config.openai_apikey}` } }
  );
  return response.data.text;
};

// --------------------------------------------------
// RESUMIR CON CHATGPT (idéntico a audioFlow)
// --------------------------------------------------
const resumirTexto = async (texto) => {
  const response = await axios.post(
    'https://api.openai.com/v1/chat/completions',
    {
      model: 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: `Sos un asistente que resume textos de forma clara y concisa en español rioplatense.
Hacé un resumen en 3 o 4 líneas destacando los puntos más importantes.
Solo devolvé el resumen, sin explicaciones ni introducciones.`
        },
        { role: 'user', content: texto }
      ],
      temperature: 0.3
    },
    { headers: { Authorization: `Bearer ${config.openai_apikey}`, 'Content-Type': 'application/json' } }
  );
  return response.data.choices[0].message.content;
};

// --------------------------------------------------
// HELPER: enviar link de pago al Plan Pro
// --------------------------------------------------
const enviarLinkPro = async (telefono, ctxFn, motivo = '') => {
  try {
    const { linkPago } = await crearLinkPago({ telefono, plan: 'pro' });
    return ctxFn.flowDynamic([{
      body:
        `${motivo}\n\n` +
        `🚀 *Plan Pro — $5.000/mes*\n` +
        `• 200 min/mes de transcripción\n` +
        `• Hasta 20 min por audio o video\n` +
        `• 🎬 *Transcripción de videos de YouTube*\n\n` +
        `👉 ${linkPago}`
    }]);
  } catch (err) {
    console.error('❌ Error generando link Pro:', err.message);
    return ctxFn.flowDynamic([{
      body: '⚠️ Hubo un error al generar el link de pago. Intentá de nuevo.'
    }]);
  }
};

// --------------------------------------------------
// FLOW: YouTube
// Se dispara cuando el usuario manda un mensaje de texto
// que contiene una URL de YouTube. La detección se hace
// en el welcomeFlow (ver audioFlow.js) que redirige aquí.
//
// Palabra clave especial: "yt:" seguido de la URL
// (el welcomeFlow la reescribe así para enrutar al flow)
// --------------------------------------------------
export const youtubeFlow = addKeyword(['yt:'])
  .addAction(async (ctx, ctxFn) => {
    const telefono = ctx.from;
    let tempPath = null;
    let mutexAdquirido = false;

    // Extraer la URL del body (formato: "yt: https://...")
    const body = (ctx.body || '').replace(/^yt:\s*/i, '').trim();
    const urlYoutube = extraerUrlYoutube(body) || body;
    const videoId    = extraerIdYoutube(body) || `tmp_${Date.now()}`;

    // ── Mutex ──
    if (!esVIP(telefono)) {
      const adquirido = adquirirMutex(`yt_${telefono}`);
      if (!adquirido) {
        return ctxFn.flowDynamic([{
          body: '⏳ Ya estoy procesando un video tuyo. Esperá un momento.'
        }]);
      }
      mutexAdquirido = true;
    }

    try {
      // ── Cargar / crear usuario ──
      let usuario = await Usuario.findOne({ telefono });
      if (!usuario) usuario = await Usuario.create({ telefono });
      await usuario.resetearMinutosSiCorresponde();

      // ── Verificar plan (solo Pro o VIP) ──
      if (!esVIP(telefono)) {
        if (usuario.plan !== PLAN_REQUERIDO) {
          return enviarLinkPro(
            telefono,
            ctxFn,
            `🎬 La transcripción de videos de YouTube es exclusiva del *Plan Pro*.`
          );
        }

        // Plan vencido
        if (usuario.fechaVencimiento && usuario.fechaVencimiento < new Date()) {
          await ctxFn.flowDynamic([{
            body: '⚠️ Tu plan venció. Renovalo para seguir usando el servicio.'
          }]);
          return enviarLinkPro(telefono, ctxFn, '🔄 *Renovar Plan Pro*');
        }

        // Sin crédito
        const minutosRestantes = PLANES.pro.minutosMax - usuario.minutosUsados;
        if (minutosRestantes <= 0) {
          return enviarLinkPro(
            telefono,
            ctxFn,
            '⛔ Usaste todos tus minutos del mes. Renová para continuar.'
          );
        }
      }

      // ── Aviso de procesamiento ──
      await ctxFn.flowDynamic([{
        body: `🎬 Procesando el video de YouTube...\n⏳ Esto puede tardar unos segundos.`
      }]);

      // ── Obtener duración ANTES de descargar ──
      const duracionMin = await obtenerDuracionYoutube(urlYoutube);

      if (duracionMin === null) {
        return ctxFn.flowDynamic([{
          body:
            '⚠️ No pude acceder al video. Verificá que:\n' +
            '• La URL sea correcta y el video sea público\n' +
            '• No sea una transmisión en vivo\n\n' +
            'Intentá de nuevo con otro link.'
        }]);
      }

      if (duracionMin > MAX_MIN_YOUTUBE) {
        return ctxFn.flowDynamic([{
          body:
            `⛔ El video dura *${Math.ceil(duracionMin)} minutos* y el límite es *${MAX_MIN_YOUTUBE} min*.\n\n` +
            `Enviá un video más corto.`
        }]);
      }

      // ── Chequear crédito suficiente ──
      if (!esVIP(telefono)) {
        const minutosRestantes = PLANES.pro.minutosMax - usuario.minutosUsados;
        if (duracionMin > minutosRestantes) {
          return ctxFn.flowDynamic([{
            body:
              `⛔ El video dura *${Math.ceil(duracionMin)} min* pero solo te quedan ` +
              `*${Math.floor(minutosRestantes)} min*.\n\n` +
              `Renová el plan para seguir transcribiendo.`
          }]);
        }
      }

      // ── Descargar audio ──
      await ctxFn.flowDynamic([{ body: '⬇️ Descargando audio del video...' }]);
      tempPath = await descargarAudioYoutube(urlYoutube, videoId);
      console.log(`✅ Audio descargado: ${tempPath}`);

      // ── Transcribir ──
      await ctxFn.flowDynamic([{ body: '📝 Transcribiendo con Whisper...' }]);
      const transcripcion = await transcribirArchivo(tempPath);
      console.log('📝 Transcripción YT:', transcripcion.slice(0, 100), '...');

      // ── Resumir ──
      const resumen = await resumirTexto(transcripcion);
      console.log('📌 Resumen YT:', resumen);

      // ── Guardar en DB ──
      await Audio.create({
        telefono,
        transcripcion,
        resumen,
        duracion: duracionMin,
        tipo: 'transcripcion'
      });

      // ── Descontar minutos (atómico) ──
      if (!esVIP(telefono)) {
        const actualizado = await Usuario.findOneAndUpdate(
          {
            telefono,
            minutosUsados: { $lte: PLANES.pro.minutosMax - duracionMin }
          },
          { $inc: { minutosUsados: duracionMin } },
          { new: true }
        );

        if (!actualizado) {
          console.warn(`⚠️ Race condition YT para ${telefono}`);
          return ctxFn.flowDynamic([{ body: '⛔ No tenés minutos suficientes para este video.' }]);
        }

        usuario.minutosUsados = actualizado.minutosUsados;
      }

      // ── Enviar resultado ──
      const MAX = 900;
      const mensajes = [];

      if (transcripcion.length > MAX) {
        mensajes.push({ body: `📌 *Resumen:*\n${resumen}` });
        let i = 0, parte = 1;
        const totalPartes = Math.ceil(transcripcion.length / MAX);
        while (i < transcripcion.length) {
          const fragmento = transcripcion.slice(i, i + MAX);
          mensajes.push({ body: `📝 *Transcripción (${parte}/${totalPartes}):*\n${fragmento}` });
          i += MAX;
          parte++;
        }
      } else {
        mensajes.push({
          body: `📝 *Transcripción:*\n${transcripcion}\n\n📌 *Resumen:*\n${resumen}`
        });
      }

      // Aviso de crédito restante
      if (!esVIP(telefono)) {
        const restantes = PLANES.pro.minutosMax - usuario.minutosUsados;
        if (restantes <= 20) {
          mensajes.push({
            body: `⚠️ Te quedan solo *${Math.floor(restantes)} minutos* este mes.`
          });
        }
      }

      await ctxFn.flowDynamic(mensajes);

    } catch (err) {
      console.error('❌ Error en youtubeFlow:', err.message);
      await ctxFn.flowDynamic([{
        body: '⚠️ Hubo un error al procesar el video. Verificá que la URL sea correcta e intentá de nuevo.'
      }]);
    } finally {
      if (mutexAdquirido) liberarMutex(`yt_${telefono}`);

      if (tempPath && fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
        console.log('🗑️ Archivo temporal YT eliminado');
      }
    }
  });