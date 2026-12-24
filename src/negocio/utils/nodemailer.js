import crypto from 'crypto';
import path from 'path';
import { createTransport } from 'nodemailer';
import loggerInfo from './pinoInfo.js';
import loggerError from './pinoError.js';
import { SERVICEEMAIL, PORTEMAIL, EMAILADMIN, PASSWORDADMIN } from '../../config/config.js';
import { ContainerPg } from '../../daos/container/containerPg.js';

let daoEscuelas = null;

function getDaoEscuelas() {
  if (!daoEscuelas) {
    daoEscuelas = new ContainerPg();
  }
  return daoEscuelas;
}

function descifrarClaveEmail(valorCifrado) {
  if (!valorCifrado) return null;

  const partes = String(valorCifrado).split(':');
  if (partes.length !== 3) {
    return String(valorCifrado).replace(/\s+/g, '').trim();
  }

  const [ivHex, authTagHex, encryptedHex] = partes;
  const claveSecreta = process.env.EMAIL_SECRET_KEY || process.env.SALTEV || 'clave_por_defecto_cambiar';
  const key = crypto.createHash('sha256').update(String(claveSecreta)).digest();

  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  const desencriptado = Buffer.concat([
    decipher.update(Buffer.from(encryptedHex, 'hex')),
    decipher.final()
  ]);

  return desencriptado.toString('utf8').replace(/\s+/g, '').trim();
}

/**
 * `idEstablecimientoOrEscuela` puede ser el `id_establecimiento` (del token)
 * o un objeto `escuela` ya consultado. Si falta o no tiene correo/clave, usa `.env`.
 */
export default async function enviarMail(
  from,
  to,
  subject,
  html,
  attachment,
  idEstablecimientoOrEscuela = null,
  filenameOverride = null
) {
  let escuela = null;

  if (idEstablecimientoOrEscuela && typeof idEstablecimientoOrEscuela === 'object') {
    escuela = idEstablecimientoOrEscuela;
  } else if (idEstablecimientoOrEscuela) {
    try {
      escuela = await getDaoEscuelas().getEscuela(idEstablecimientoOrEscuela);
    } catch (err) {
      loggerError(err);
    }
  }

  const correoEscuela = escuela?.correo ? String(escuela.correo).trim() : null;
  const claveEscuela = escuela?.clave_aplicacion_email
    ? descifrarClaveEmail(escuela.clave_aplicacion_email)
    : null;

  const usuarioSMTP = correoEscuela || EMAILADMIN;
  const claveSMTP = claveEscuela || PASSWORDADMIN;

  const remitenteFinal = correoEscuela
    ? (escuela?.entidadeducativa
        ? `"${escuela.entidadeducativa}" <${correoEscuela}>`
        : correoEscuela)
    : (from || EMAILADMIN);

  const clienteNodemailer = createTransport({
    service: SERVICEEMAIL,
    port: Number(PORTEMAIL) || 587,
    auth: {
      user: usuarioSMTP,
      pass: claveSMTP
    }
  });

  let adjuntos = [];
  if (attachment) {
    const esObjeto = typeof attachment === 'object' && attachment !== null;
    const rutaAdjunto = esObjeto ? attachment.path : attachment;
    const nombreCrudo =
      filenameOverride ||
      (esObjeto ? attachment.filename : null) ||
      (rutaAdjunto ? path.basename(String(rutaAdjunto)) : 'adjunto.pdf');

    const nombreLimpio = path
      .basename(String(nombreCrudo))
      .replace(/[^a-zA-Z0-9._-]/g, '_');

    if (rutaAdjunto) {
      adjuntos = [{ filename: nombreLimpio, path: rutaAdjunto }];
    }
  }

  const mailOptions = {
    from: remitenteFinal,
    to,
    subject,
    html,
    ...(adjuntos.length ? { attachments: adjuntos } : {})
  };

  try {
    const info = await clienteNodemailer.sendMail(mailOptions);
    loggerInfo(info);
    return info;
  } catch (error) {
    loggerError(error);
    throw error;
  }
}