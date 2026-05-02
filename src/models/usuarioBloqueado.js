import mongoose from 'mongoose';

// --------------------------------------------------
// Guarda los teléfonos bloqueados permanentemente.
// No tiene TTL — el bloqueo es indefinido hasta que
// se desbloquee manualmente desde el endpoint admin.
// --------------------------------------------------
const UsuarioBloqueadoSchema = new mongoose.Schema({
  telefono:  { type: String, required: true, unique: true, index: true },
  motivo:    { type: String, default: 'spam' },
  creadoEn:  { type: Date, default: Date.now }
});

export default mongoose.model('UsuarioBloqueado', UsuarioBloqueadoSchema);