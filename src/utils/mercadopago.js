import { MercadoPagoConfig, Preference } from 'mercadopago';

// --------------------------------------------------
// CONFIGURACIÓN
// --------------------------------------------------
const client = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN,
  options: { timeout: 10000 }
});

const preference = new Preference(client);

// --------------------------------------------------
// NÚMERO DE WHATSAPP (sin + ni espacios)
// --------------------------------------------------
const WA_NUMBER = '5491169544840';

const WA_URL = (texto) =>
  `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(texto)}`;

// --------------------------------------------------
// PLANES
// --------------------------------------------------
export const PLANES_MP = {
  basico: {
    nombre: 'Plan Básico',
    precio: 2500,         // ✅ PRECIO DE PRUEBA (original: 2500)
    descripcion: '60 min/mes · Máx. 10 min por audio'
  },
  pro: {
    nombre: 'Plan Pro',
    precio: 5000,
    descripcion: '200 min/mes · Máx. 20 min por audio'
  }
};

// --------------------------------------------------
// CREAR LINK DE PAGO
// --------------------------------------------------
export const crearLinkPago = async ({ telefono, plan }) => {
  const planData = PLANES_MP[plan];
  if (!planData) throw new Error(`Plan desconocido: ${plan}`);

  const body = {
    items: [
      {
        title: `🎙️ ${planData.nombre} — Transcripción de Audios`,
        description: planData.descripcion,
        quantity: 1,
        unit_price: planData.precio,
        currency_id: 'ARS'
      }
    ],
    back_urls: {
      success: WA_URL('✅ ¡Acabo de pagar! ¿Mi plan ya está activo?'),
      failure: WA_URL('❌ Tuve un problema con el pago. ¿Me podés ayudar?'),
      pending: WA_URL('⏳ Mi pago quedó pendiente. ¿Cuándo se activa el plan?')
    },
    notification_url: process.env.MP_WEBHOOK_URL,
    external_reference: `${plan}__${telefono}`,
    auto_return: 'approved'  // solo redirige automáticamente en pagos aprobados
  };

  const result = await preference.create({ body });

  return {
    linkPago: result.init_point,
    preferenceId: result.id,
    precio: planData.precio
  };
};
