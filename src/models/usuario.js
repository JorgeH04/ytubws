import mongoose from 'mongoose';

// --------------------------------------------------
// CONFIGURACIÓN DE PLANES
// --------------------------------------------------
export const PLANES = {
  free: {
    nombre: 'Gratuito',
    audiosMax: 2,          // cantidad máxima de audios
    minutosMax: null,       // no aplica
    maxMinPorAudio: 0.5,   // máx 30 seg por audio
    precio: 0,
    youtube: false,
  },
  basico: {
    nombre: 'Básico',
    audiosMax: null,
    minutosMax: 100,        // 100 min/mes (audios + YouTube compartido)
    maxMinPorAudio: 10,     // máx 10 min por audio de WhatsApp
    maxMinPorVideo: 20,     // máx 20 min por video de YouTube
    precio: 2500,
    youtube: true,          // ✅ YouTube incluido
  },
  pro: {
    nombre: 'Pro',
    audiosMax: null,
    minutosMax: 200,        // 200 min/mes (audios + YouTube compartido)
    maxMinPorAudio: 20,     // máx 20 min por audio
    maxMinPorVideo: 20,     // máx 20 min por video de YouTube
    precio: 5000,
    youtube: true,          // ✅ YouTube incluido
  },
};

const UsuarioSchema = new mongoose.Schema({
  telefono:         { type: String, required: true, unique: true, index: true },
  plan:             { type: String, enum: ['free', 'basico', 'pro'], default: 'free' },
  audiosUsados:     { type: Number, default: 0 },   // para plan free
  minutosUsados:    { type: Number, default: 0 },   // acumulado mensual planes pagos
  fechaVencimiento: { type: Date, default: null },   // vencimiento plan pago
  fechaUltimoReset: { type: Date, default: null },
  activo:           { type: Boolean, default: true },
  creadoEn:         { type: Date, default: Date.now }
});

// --------------------------------------------------
// MÉTODO: resetear minutos si corresponde a un nuevo período
// --------------------------------------------------
UsuarioSchema.methods.resetearMinutosSiCorresponde = async function () {
  if (this.plan === 'free') return;
  if (!this.fechaUltimoReset) return;

  const dias = parseFloat(process.env.VENCIMIENTO_DIAS ?? '30');
  const msPorPeriodo = dias * 24 * 60 * 60 * 1000;
  const ahora = Date.now();
  const desde = new Date(this.fechaUltimoReset).getTime();

  if (ahora - desde >= msPorPeriodo) {
    console.log(`🔄 Reseteando minutos para ${this.telefono} — nuevo período iniciado`);
    this.minutosUsados = 0;
    this.fechaUltimoReset = new Date();
    await this.save();
  }
};

// --------------------------------------------------
// MÉTODO: chequear si puede procesar un audio
// --------------------------------------------------
UsuarioSchema.methods.puedeTranscribir = function (duracionMin = 0) {
  const vip = (process.env.NUMEROS_VIP || '').split(',').map(n => n.trim()).filter(Boolean);
  if (vip.includes(this.telefono)) {
    return { permitido: true, motivo: null };
  }

  const plan = PLANES[this.plan];

  if (this.plan === 'free') {
    if (this.audiosUsados >= plan.audiosMax) {
      return { permitido: false, motivo: 'sin_credito' };
    }
    if (duracionMin > plan.maxMinPorAudio) {
      return { permitido: false, motivo: 'audio_largo' };
    }
    return { permitido: true, motivo: null };
  }

  if (this.fechaVencimiento && this.fechaVencimiento < new Date()) {
    return { permitido: false, motivo: 'plan_vencido' };
  }

  if (duracionMin > plan.maxMinPorAudio) {
    return { permitido: false, motivo: 'audio_largo' };
  }

  if (this.minutosUsados + duracionMin > plan.minutosMax) {
    return { permitido: false, motivo: 'sin_credito' };
  }

  return { permitido: true, motivo: null };
};

export default mongoose.model('Usuario', UsuarioSchema);