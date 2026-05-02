import mongoose from 'mongoose';

// --------------------------------------------------
// Guarda los IDs de pagos ya procesados para evitar
// que los reintentos de MP activen el plan más de una vez.
// El TTL de 24 horas borra los registros viejos automáticamente.
// --------------------------------------------------
const PagoProcesadoSchema = new mongoose.Schema({
  pagoId: { type: String, required: true, unique: true, index: true },
  creadoEn: { type: Date, default: Date.now, expires: 60 * 60 * 24 } // TTL 24 horas
});

export default mongoose.model('PagoProcesado', PagoProcesadoSchema);