import cron from 'node-cron';
import Usuario from '../models/usuario.js';
import { crearLinkPago } from '../utils/mercadopago.js';

// --------------------------------------------------
// CRON: aviso de vencimiento proximo
// Corre todos los dias a las 10:00 AM
// Avisa a usuarios cuyo plan vence en los proximos 2 dias
// --------------------------------------------------
export const iniciarCronVencimiento = (provider) => {
  cron.schedule('0 10 * * *', async () => {
    console.log('Ejecutando cron de vencimientos proximos...');

    try {
      const ahora = new Date();
      const en2dias = new Date();
      en2dias.setDate(en2dias.getDate() + 2);

      // Buscar usuarios con plan pago que vencen en las proximas 48 horas
      const usuariosPorVencer = await Usuario.find({
        plan: { $in: ['basico', 'pro'] },
        fechaVencimiento: { $gte: ahora, $lte: en2dias }
      });

      console.log('Usuarios por vencer en 2 dias: ' + usuariosPorVencer.length);

      for (const usuario of usuariosPorVencer) {
        try {
          const { linkPago } = await crearLinkPago({
            telefono: usuario.telefono,
            plan: usuario.plan
          });

          const nombrePlan = usuario.plan === 'basico' ? 'Basico' : 'Pro';
          const vencimiento = usuario.fechaVencimiento.toLocaleDateString('es-AR');

          await provider.sendMessage(
            usuario.telefono + '@s.whatsapp.net',
            'Tu Plan ' + nombrePlan + ' vence el ' + vencimiento + '.\n\n' +
            'Para renovarlo y no quedarte sin servicio, hace clic aca:\n' +
            linkPago + '\n\n' +
            'Una vez acreditado el pago, tu plan se renueva automaticamente.',
            {}
          );

          console.log('Aviso de vencimiento enviado a: ' + usuario.telefono);

          // Pequeña pausa entre mensajes para no saturar la API
          await new Promise(resolve => setTimeout(resolve, 1000));

        } catch (err) {
          console.error('Error enviando aviso a ' + usuario.telefono + ':', err.message);
        }
      }

    } catch (err) {
      console.error('Error en cron de vencimientos:', err.message);
    }
  }, {
    timezone: 'America/Argentina/Buenos_Aires'
  });

  console.log('Cron de vencimientos iniciado (diario a las 10:00 AM)');
};
