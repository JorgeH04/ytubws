import mongoose from 'mongoose';

const AudioSchema = new mongoose.Schema({
  telefono:      { type: String, required: true, index: true },
  transcripcion: { type: String, required: true },
  resumen:       { type: String, default: null },
  tipo:          { type: String, enum: ['comando', 'transcripcion'], default: 'transcripcion' },
  duracion:      { type: Number, default: null },
  creadoEn:      { type: Date, default: Date.now, expires: 60 * 60 * 12 } // TTL: 12 horas
});

export default mongoose.model('Audio', AudioSchema);

