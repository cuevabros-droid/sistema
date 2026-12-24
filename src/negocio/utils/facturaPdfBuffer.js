import fs from 'fs/promises';
import path from 'path';
import React from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import QRCode from 'qrcode';
import { FacturaPDF } from './facturaPDF.js';

const LOGO_CACHE_TTL_MS = 10 * 60 * 1000;
const cacheLogos = new Map();

async function resolverLogoBase64(logoRaw) {
  if (!logoRaw) return null;
  const valor = String(logoRaw).trim();
  if (!valor) return null;

  if (valor.startsWith('data:image/')) {
    return valor;
  }

  const entradaCache = cacheLogos.get(valor);
  if (entradaCache && Date.now() - entradaCache.timestamp < LOGO_CACHE_TTL_MS) {
    return entradaCache.dataUri;
  }

  const rutaFisica = path.join(
    process.cwd(),
    'public',
    valor.replace(/^\/+/, '')
  );

  try {
    const bufferLogo = await fs.readFile(rutaFisica);
    const ext = path.extname(rutaFisica).toLowerCase();
    const mime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/png';
    const dataUri = `data:${mime};base64,${bufferLogo.toString('base64')}`;

    cacheLogos.set(valor, { dataUri, timestamp: Date.now() });
    return dataUri;
  } catch {
    cacheLogos.set(valor, { dataUri: null, timestamp: Date.now() });
    return null;
  }
}

export async function renderFacturaPdfBuffer(data) {
  const payload = {
    ...data,
    emisor: { ...(data?.emisor || {}) },
    afip: data?.afip ? { ...data.afip } : undefined
  };

  if (payload.afip) {
    const urlQr =
      typeof payload.afip.qrUrl === 'string' && payload.afip.qrUrl.trim().length > 0
        ? payload.afip.qrUrl.trim()
        : 'https://www.afip.gob.ar/fe/qr/';

    payload.afip.qrUrl = urlQr;
    payload.afip.qrDataUrl = await QRCode.toDataURL(urlQr, {
      errorCorrectionLevel: 'L',
      margin: 2,
      scale: 6,
      color: { dark: '#000000', light: '#FFFFFF' }
    });
  }

  payload.emisor.logoUrl = await resolverLogoBase64(payload.emisor?.logoUrl);

  const doc = React.createElement(FacturaPDF, { data: payload });
  return await renderToBuffer(doc);
}