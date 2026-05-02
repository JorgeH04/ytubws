import { addKeyword, EVENTS } from '@builderbot/bot';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import FormData from 'form-data';
import ffprobe from 'ffprobe';
import ffprobeStatic from 'ffprobe-static';
import Audio from '../models/audio.js';
import Usuario, { PLANES } from '../models/usuario.js';
import { config } from '../config/index.js';
import { crearLinkPago } from '../utils/mercadopago.js';
import { estaBloqueado, adquirirMutex, liberarMutex } from '../utils/rateLimiter.js';
import { YOUTUBE_REGEX, extraerUrlYoutube, extraerIdYoutube, obtenerDuracionYoutube, descargarAudioYoutube } from '../utils/youtube.js';

const MAX_MIN_YOUTUBE = 20;

// --------------------------------------------------
// HELPER: chequear si el teléfono es VIP
// --------------------------------------------------
const esVIP = (telefono) => {
  const vip = (process.env.NUMEROS_VIP || '').split(',').map(n => n.trim()).filter(Boolean);
  return vip.includes(telefono);
};

// --------------------------------------------------
// HELPER: chequear si el plan tiene YouTube
// --------------------------------------------------
const planTieneYoutube = (plan) => PLANES[plan]?.youtube === true;

// --------------------------------------------------
// DESCARGAR AUDIO DESDE META
// --------------------------------------------------
const downloadAudio = async (mediaId) => {
  const mediaResponse = await axios.get(
    `https://graph.facebook.com/${config.version}/${mediaId}`,
    { headers: { Authorization: `Bearer ${config.jwtToken}` } }
  );
  const fileUrl = mediaResponse.data.url;
  const audioResponse = await axios.get(fileUrl, {
    responseType: 'arraybuffer',
    headers: { Authorization: `Bearer ${config.jwtToken}` }
  });
  const tempPath = path.resolve(`./temp_${mediaId}.ogg`);
  fs.writeFileSync(tempPath, audioResponse.data);
  return tempPath;
};

// --------------------------------------------------
// OBTENER DURACION DEL AUDIO EN MINUTOS
// --------------------------------------------------
const obtenerDuracionMinutos = async (filePath) => {
  try {
    const info = await ffprobe(filePath, { path: ffprobeStatic.path });
    const duracionSegundos = info?.streams?.[0]?.duration ?? 0;
    return duracionSegundos / 60;
  } catch (err) {
    console.error('⚠️ No se pudo obtener la duración del audio:', err.message);
    return 0;
  }
};

// --------------------------------------------------
// TRANSCRIBIR CON WHISPER
// --------------------------------------------------
const transcribirArchivo = async (filePath, filename = 'audio.ogg', contentType = 'audio/ogg') => {
  const formData = new FormData();
  formData.append('file', fs.createReadStream(filePath), { filename, contentType });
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
// RESUMIR CON CHATGPT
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
// HELPER: menu desplegable de planes
// --------------------------------------------------
const enviarMenuPlanes = (telefono, ctxFn, textoBody = null) => {
  return ctxFn.provider.sendList(telefono, {
    header: { type: 'text', text: '🎙️ Transcripción de Audios' },
    body: {
      text: textoBody ||
        `💎 *Planes disponibles*\n\nElegí el plan que mejor se adapte a tus necesidades:`
    },
    footer: { text: 'Seleccioná una opción' },
    action: {
      button: 'Ver planes',
      sections: [
        {
          title: '💳 Planes de suscripción',
          rows: [
            {
              id: 'plan_basico',
              title: '⭐ Básico — $2.500/mes',
              description: '100 min/mes · Máx. 10 min/audio · 🎬 YouTube'
            },
            {
              id: 'plan_pro',
              title: '🚀 Pro — $5.000/mes',
              description: '200 min/mes · Máx. 20 min/audio · 🎬 YouTube'
            }
          ]
        }
      ]
    }
  });
};

// --------------------------------------------------
// HELPER: generar y enviar link de pago
// --------------------------------------------------
const enviarLinkPago = async (telefono, plan, ctxFn) => {
  try {
    const { linkPago, precio } = await crearLinkPago({ telefono, plan });
    const nombrePlan = plan === 'basico' ? 'Básico' : 'Pro';
    return ctxFn.flowDynamic([{
      body:
        `✅ *Plan ${nombrePlan} — $${precio.toLocaleString('es-AR')}/mes*\n\n` +
        `Para activarlo, completá el pago:\n` +
        `👉 ${linkPago}\n\n` +
        `Una vez acreditado, tu plan se activa automáticamente 🚀`
    }]);
  } catch (err) {
    console.error('❌ Error creando link de pago:', err.message);
    return ctxFn.flowDynamic([{
      body: '⚠️ Hubo un error al generar el link de pago. Intentá de nuevo.'
    }]);
  }
};

// --------------------------------------------------
// NOTIFICACIONES AUTOMATICAS DE CREDITO
// --------------------------------------------------
const notificarCredito = async (usuario, ctxFn) => {
  if (usuario.plan === 'free') return;

  const plan = PLANES[usuario.plan];
  const minutosUsados = usuario.minutosUsados;
  const minutosMax = plan.minutosMax;
  const minutosRestantes = minutosMax - minutosUsados;
  const porcentajeUsado = (minutosUsados / minutosMax) * 100;
  const telefono = usuario.telefono;

  if (minutosRestantes <= 0) {
    try {
      const { linkPago } = await crearLinkPago({
        telefono,
        plan: usuario.plan === 'basico' ? 'pro' : 'basico'
      });
      const textoUpgrade = usuario.plan === 'basico'
        ? `¿Querés seguir? Hacé upgrade al *Plan Pro* con *200 min/mes*:\n👉 ${linkPago}`
        : `Renová el Plan Pro para seguir transcribiendo:\n👉 ${linkPago}`;
      await ctxFn.flowDynamic([{
        body: `⛔ *Usaste todos tus minutos del mes.*\n\n${textoUpgrade}`
      }]);
    } catch (err) {
      console.error('❌ Error generando link:', err.message);
    }
    return;
  }

  if (porcentajeUsado >= 80) {
    await ctxFn.flowDynamic([{
      body:
        `⚠️ *Estás usando el ${Math.round(porcentajeUsado)}% de tus minutos.*\n\n` +
        `Te quedan solo *${Math.floor(minutosRestantes)} minutos* este mes.`
    }]);
    return;
  }

  if (porcentajeUsado >= 50) {
    await ctxFn.flowDynamic([{
      body:
        `📊 *Llevas el 50% de tus minutos usados.*\n\n` +
        `Te quedan *${Math.floor(minutosRestantes)} minutos* este mes.`
    }]);
  }
};

// --------------------------------------------------
// LÓGICA YOUTUBE — procesamiento completo inline
// --------------------------------------------------
const procesarYoutube = async (urlYoutube, telefono, ctxFn) => {
  const videoId = extraerIdYoutube(urlYoutube) || `tmp_${Date.now()}`;
  let tempPath = null;
  let mutexAdquirido = false;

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
    let usuario = await Usuario.findOne({ telefono });
    if (!usuario) usuario = await Usuario.create({ telefono });
    await usuario.resetearMinutosSiCorresponde();

    // ── Verificar acceso a YouTube ──
    if (!esVIP(telefono)) {
      if (!planTieneYoutube(usuario.plan)) {
        // Plan free — ofrecer cualquier plan pago
        try {
          const { linkPago } = await crearLinkPago({ telefono, plan: 'basico' });
          return ctxFn.flowDynamic([{
            body:
              `🎬 La transcripción de videos de YouTube está disponible en los planes pagos.\n\n` +
              `⭐ *Plan Básico — $2.500/mes*\n` +
              `• 100 min/mes · Audios WhatsApp + YouTube\n\n` +
              `👉 ${linkPago}\n\n` +
              `O escribí *plan pro* para ver el Plan Pro.`
          }]);
        } catch (err) {
          return enviarMenuPlanes(telefono, ctxFn, `💎 *Suscribite para usar YouTube*`);
        }
      }

      if (usuario.fechaVencimiento && usuario.fechaVencimiento < new Date()) {
        await ctxFn.flowDynamic([{ body: '⚠️ Tu plan venció. Renovalo para seguir usando el servicio.' }]);
        return enviarMenuPlanes(telefono, ctxFn, '🔄 *Renovar plan*\n\nElegí el plan que querés contratar:');
      }

      const minutosRestantes = PLANES[usuario.plan].minutosMax - usuario.minutosUsados;
      if (minutosRestantes <= 0) {
        return enviarMenuPlanes(telefono, ctxFn, '⛔ Usaste todos tus minutos del mes.\n\n💎 *Renovar o hacer upgrade:*');
      }
    }

    // ── Mensaje único de procesamiento ──
    await ctxFn.flowDynamic([{
      body: `🎬 Procesando el video de YouTube...\n⏳ Esto puede tardar unos segundos.`
    }]);

    // ── Obtener duración antes de descargar ──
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

    if (!esVIP(telefono)) {
      const planData = PLANES[usuario.plan];
      const minutosRestantes = planData.minutosMax - usuario.minutosUsados;
      if (duracionMin > minutosRestantes) {
        return ctxFn.flowDynamic([{
          body:
            `⛔ El video dura *${Math.ceil(duracionMin)} min* pero solo te quedan ` +
            `*${Math.floor(minutosRestantes)} min*.\n\nRenová el plan para seguir transcribiendo.`
        }]);
      }
    }

    tempPath = await descargarAudioYoutube(urlYoutube, videoId);
    console.log(`✅ Audio YT descargado: ${tempPath}`);

    const transcripcion = await transcribirArchivo(tempPath, 'audio.mp3', 'audio/mpeg');
    console.log('📝 Transcripción YT:', transcripcion.slice(0, 100), '...');

    const resumen = await resumirTexto(transcripcion);
    console.log('📌 Resumen YT:', resumen);

    await Audio.create({ telefono, transcripcion, resumen, duracion: duracionMin, tipo: 'transcripcion' });

    // ── Descontar minutos (atómico) ──
    if (!esVIP(telefono)) {
      const planData = PLANES[usuario.plan];
      const actualizado = await Usuario.findOneAndUpdate(
        { telefono, minutosUsados: { $lte: planData.minutosMax - duracionMin } },
        { $inc: { minutosUsados: duracionMin } },
        { new: true }
      );

      if (!actualizado) {
        console.warn(`⚠️ Race condition YT para ${telefono}`);
        return ctxFn.flowDynamic([{ body: '⛔ No tenés minutos suficientes para este video.' }]);
      }

      usuario.minutosUsados = actualizado.minutosUsados;
    }

    // ── Armar y enviar resultado ──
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
      mensajes.push({ body: `📝 *Transcripción:*\n${transcripcion}\n\n📌 *Resumen:*\n${resumen}` });
    }

    if (!esVIP(telefono)) {
      const planData = PLANES[usuario.plan];
      const restantes = planData.minutosMax - usuario.minutosUsados;
      if (restantes <= 20) {
        mensajes.push({ body: `⚠️ Te quedan solo *${Math.floor(restantes)} minutos* este mes.` });
      }
    }

    await ctxFn.flowDynamic(mensajes);

  } catch (err) {
    console.error('❌ Error en procesarYoutube:', err.message);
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
};

// --------------------------------------------------
// FLOW: bienvenida
// --------------------------------------------------
const welcomeFlow = addKeyword(EVENTS.WELCOME)
  .addAction(async (ctx, ctxFn) => {
    const telefono = ctx.from;
    const input = (ctx.body || '').trim().toLowerCase();
    const inputOriginal = (ctx.body || '').trim();

    if (!esVIP(telefono)) {
      if (estaBloqueado(telefono, { maxMensajes: 4, ventanaMs: 60_000 })) {
        console.log(`🚫 Rate limit alcanzado para ${telefono} — ignorando mensaje`);
        return;
      }
    }

    console.log('━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('📥 INPUT:', input);
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━');

    // 🎬 DETECCIÓN DE URL DE YOUTUBE
    if (YOUTUBE_REGEX.test(inputOriginal)) {
      const urlDetectada = extraerUrlYoutube(inputOriginal);
      console.log(`🎬 URL de YouTube detectada: ${urlDetectada}`);
      return procesarYoutube(urlDetectada, telefono, ctxFn);
    }

    if (input === 'plan_basico') {
      return enviarLinkPago(telefono, 'basico', ctxFn);
    }

    if (input === 'plan_pro') {
      return enviarLinkPago(telefono, 'pro', ctxFn);
    }

    let usuario = await Usuario.findOne({ telefono });
    const esNuevo = !usuario;
    if (!usuario) usuario = await Usuario.create({ telefono });

    if (esNuevo) {
      return ctxFn.flowDynamic([{
        body:
          `👋 ¡Hola! Soy el bot de *transcripción de Megadev*.\n\n` +
          `🎙️ Mandame un audio de voz o 🎬 un link de YouTube y te devuelvo ` +
          `la *transcripción completa* + un *resumen*.\n\n` +
          `🎁 Tenés *2 audios gratuitos* para probar (hasta 30 seg cada uno).\n\n` +
          `Con cualquier plan pago tenés acceso a YouTube y WhatsApp 👇`
      }]);
    }

    if (esVIP(telefono)) {
      return ctxFn.flowDynamic([{
        body: `🎙️ Mandame un audio de WhatsApp o 🎬 un link de YouTube.\n\n⭐ Acceso VIP activo!`
      }]);
    }

    await usuario.resetearMinutosSiCorresponde();

    const plan = PLANES[usuario.plan];

    if (usuario.plan === 'free') {
      const restantes = plan.audiosMax - usuario.audiosUsados;

      if (restantes === 0) {
        await ctxFn.flowDynamic([{
          body: `⛔ Ya usaste tus *2 audios gratuitos*.`
        }]);
        return enviarMenuPlanes(telefono, ctxFn,
          `💎 *Suscribite para seguir transcribiendo*\n\nAmbos planes incluyen audios de WhatsApp y videos de YouTube:`
        );
      }

      return ctxFn.flowDynamic([{
        body:
          `🎙️ Mandame un audio de voz.\n\n` +
          `🎁 Te quedan *${restantes} audio(s) gratuito(s)* (hasta 30 seg).\n\n` +
          `Con un plan pago podés transcribir audios más largos y videos de YouTube 🎬`
      }]);
    }

    const restantes = plan.minutosMax - usuario.minutosUsados;

    if (usuario.fechaVencimiento && usuario.fechaVencimiento < new Date()) {
      await ctxFn.flowDynamic([{ body: `⚠️ Tu plan venció.` }]);
      return enviarMenuPlanes(telefono, ctxFn, `🔄 *Renovar plan*\n\nElegí el plan que querés contratar:`);
    }

    if (restantes <= 0) {
      await ctxFn.flowDynamic([{ body: `⛔ Usaste todos tus minutos del mes.` }]);
      return enviarMenuPlanes(telefono, ctxFn, `💎 *Renovar o hacer upgrade:*`);
    }

    return ctxFn.flowDynamic([{
      body:
        `🎙️ Mandame un audio de WhatsApp o 🎬 un link de YouTube.\n\n` +
        `📊 Plan *${plan.nombre}*: te quedan *${Math.floor(restantes)} min* este mes.`
    }]);
  });

// --------------------------------------------------
// FLOW: audio
// --------------------------------------------------
const audioFlow = addKeyword(EVENTS.VOICE_NOTE)
  .addAction(async (ctx, ctxFn) => {
    const telefono = ctx.from;
    let tempPath = null;
    let mutexAdquirido = false;

    if (!esVIP(telefono)) {
      if (estaBloqueado(telefono, { maxMensajes: 3, ventanaMs: 60_000 })) {
        console.log(`🚫 Rate limit de audios alcanzado para ${telefono} — ignorando`);
        return;
      }

      const adquirido = adquirirMutex(telefono);
      if (!adquirido) {
        console.log(`🔒 Mutex ocupado para ${telefono} — ya hay un audio en proceso`);
        return ctxFn.flowDynamic([{
          body: '⏳ Ya estoy procesando tu audio anterior. Esperá un momento.'
        }]);
      }
      mutexAdquirido = true;
    }

    try {
      let usuario = await Usuario.findOne({ telefono });
      if (!usuario) usuario = await Usuario.create({ telefono });

      await usuario.resetearMinutosSiCorresponde();

      if (!esVIP(telefono)) {
        const chequeoInicial = usuario.puedeTranscribir(0);

        if (!chequeoInicial.permitido) {
          if (chequeoInicial.motivo === 'plan_vencido') {
            await ctxFn.flowDynamic([{ body: `⚠️ Tu plan venció. Renovalo para seguir transcribiendo.` }]);
            return enviarMenuPlanes(telefono, ctxFn, `🔄 *Renovar plan*\n\nElegí el plan que querés contratar:`);
          }

          if (usuario.plan === 'free') {
            await ctxFn.flowDynamic([{ body: `⛔ Usaste tus *2 audios gratuitos*.` }]);
            return enviarMenuPlanes(telefono, ctxFn,
              `💎 *Suscribite para seguir*\n\nAmbos planes incluyen audios de WhatsApp y videos de YouTube:`
            );
          }

          await ctxFn.flowDynamic([{ body: `⛔ Usaste todos tus minutos del mes.` }]);
          return enviarMenuPlanes(telefono, ctxFn, `💎 *Renovar o hacer upgrade:*`);
        }
      }

      await ctxFn.flowDynamic([{ body: '🎙️ Procesando tu audio...' }]);

      const mediaId = ctx.fileData?.id;
      if (!mediaId) {
        return ctxFn.flowDynamic([{ body: '⚠️ No pude obtener el audio. Intentá de nuevo.' }]);
      }

      tempPath = await downloadAudio(mediaId);
      const duracionMin = await obtenerDuracionMinutos(tempPath);
      console.log(`⏱️ Duración del audio: ${duracionMin.toFixed(2)} minutos`);

      if (!esVIP(telefono)) {
        const chequeoDuracion = usuario.puedeTranscribir(duracionMin);

        if (!chequeoDuracion.permitido) {
          if (chequeoDuracion.motivo === 'audio_largo') {
            const planData = PLANES[usuario.plan];
            return ctxFn.flowDynamic([{
              body:
                `⛔ El audio dura *${Math.ceil(duracionMin)} min* y tu plan permite ` +
                `hasta *${planData.maxMinPorAudio} min* por audio.\n\n` +
                `Enviá un audio más corto o hacé upgrade al Plan Pro (hasta 20 min por audio).`
            }]);
          }

          await ctxFn.flowDynamic([{ body: `⛔ No tenés minutos suficientes para este audio.` }]);
          return enviarMenuPlanes(telefono, ctxFn, `💎 *Renovar o hacer upgrade:*`);
        }
      }

      const transcripcion = await transcribirArchivo(tempPath);
      console.log('📝 Transcripción:', transcripcion);

      const resumen = await resumirTexto(transcripcion);
      console.log('📌 Resumen:', resumen);

      await Audio.create({ telefono, transcripcion, resumen, duracion: duracionMin });

      if (!esVIP(telefono)) {
        if (usuario.plan === 'free') {
          const actualizado = await Usuario.findOneAndUpdate(
            { telefono, plan: 'free', audiosUsados: { $lt: PLANES.free.audiosMax } },
            { $inc: { audiosUsados: 1 } },
            { new: true }
          );

          if (!actualizado) {
            console.warn(`⚠️ Race condition detectado para ${telefono} — crédito ya agotado`);
            return ctxFn.flowDynamic([{ body: '⛔ Ya usaste tus audios gratuitos.' }]);
          }

          usuario.audiosUsados = actualizado.audiosUsados;
        } else {
          const planData = PLANES[usuario.plan];
          const actualizado = await Usuario.findOneAndUpdate(
            { telefono, minutosUsados: { $lte: planData.minutosMax - duracionMin } },
            { $inc: { minutosUsados: duracionMin } },
            { new: true }
          );

          if (!actualizado) {
            console.warn(`⚠️ Race condition detectado para ${telefono} — minutos agotados`);
            return ctxFn.flowDynamic([{ body: '⛔ No tenés minutos suficientes para este audio.' }]);
          }

          usuario.minutosUsados = actualizado.minutosUsados;
        }
      }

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
        mensajes.push({ body: `📝 *Transcripción:*\n${transcripcion}\n\n📌 *Resumen:*\n${resumen}` });
      }

      if (!esVIP(telefono) && usuario.plan === 'free') {
        const restantes = PLANES.free.audiosMax - usuario.audiosUsados;

        if (restantes === 1) {
          mensajes.push({ body: `⚠️ Te queda *1 audio gratuito*. Después necesitás un plan.` });
          return ctxFn.flowDynamic(mensajes);
        }

        if (restantes === 0) {
          await ctxFn.flowDynamic(mensajes);
          return enviarMenuPlanes(telefono, ctxFn,
            `🎁 Usaste tu último audio gratuito.\n\nSuscribite para seguir transcribiendo 👇`
          );
        }
      }

      await ctxFn.flowDynamic(mensajes);

      if (!esVIP(telefono)) {
        await notificarCredito(usuario, ctxFn);
      }

    } catch (err) {
      console.error('❌ Error:', err.message);
      await ctxFn.flowDynamic([{ body: '⚠️ Hubo un error al procesar tu audio. Intentá de nuevo.' }]);
    } finally {
      if (mutexAdquirido) liberarMutex(telefono);

      if (tempPath && fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
        console.log('🗑️ Archivo temporal eliminado');
      }
    }
  });

export { welcomeFlow, audioFlow };