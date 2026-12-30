import express from 'express';
import routerLogin from './routers/routerLogin.js'
import routerApiUser from './routers/routerApiUser.js'
import routerImage from './routers/routerImage.js'
import routerApiPersons from './routers/routerApiPersons.js'
import routerApiAlumnos from './routers/routerApiAlumnos.js'
import routerApiLocalidades from './routers/routerApiLocalidades.js';
import routerApiProvincias from './routers/routerApiProvincias.js';
import routerApiPaises from './routers/routerApiPaises.js';
import routerApiNacionalidades from './routers/routerApiNacionalidades.js';
import routerApiDocumentos from './routers/routerApiDocumentos.js';
import routerApiDesercion from './routers/routerApiDesercion.js';
import routerApiOcupacion from './routers/routerApiOcupacion.js';
import routerApiEstudio from './routers/routerApiEstudio.js';
import routerApiTipoAllegado from './routers/routerApiTipoAllegado.js';
import routerApiAcademica from './routers/routerApiAcademica.js';
import routerApiPagos from './routers/routerApiPagos.js';
import routerApiEscuela from './routers/routerApiEscuela.js';
import routerApiAfip from './routers/RouterApiAfip.js';
import routerApiParametros from './routers/RouterApiParametros.js';
import routerApiUsuarios from './routers/routerApiUsuarios.js';
import routerApiReportes from './routers/routerApiReportes.js';
import routerApiNotificaciones from './routers/routerApiNotificaciones.js';
import {PUERTO_POR_DEFECTO} from '../config/config.js'
import parseArgs from 'yargs/yargs'
import { multer_function } from '../negocio/utils/multer.js'
import archivoDebitoRoutes from "./routers/routerApiArchivosAfectacion.js";
import cors from 'cors'
import path from 'path';
import { fileURLToPath } from 'url';
import routerApiMarcadores from './routers/routerApiMarcadores.js';

const servidor = express()

// 1. Recrear __dirname para ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 2. Apuntar a backend/public subiendo 2 niveles desde /src/ruteo/
const publicPath = path.join(__dirname, '../../public');
//Cors
/*servidor.use(cors({
  origin: '*', // O la URL de tu frontend React
  //origin: 'http://localhost:3000', // 👈 Pones la URL exacta de tu React
  credentials: true,                // 👈 Permitir cookies de sesión atravesar dominios
  exposedHeaders: ['Content-Disposition'] // 👈 CLAVE: Permite que el navegador reconozca el adjunto
}));*/

/*servidor.use(cors({
  origin: 'http://localhost:3000', // 👈 URL exacta del frontend (SIN / al final)
  //origin: '*', // O la URL de tu frontend React
  credentials: true,                // 👈 Permitir cookies de sesión
  exposedHeaders: ['Content-Disposition']
}));*/

const envOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const allowedOrigins = [
  'http://localhost:3000',
  'http://192.168.56.1:3000',
  'https://gestion.escuelasagradafamilia.com.ar',
  ...envOrigins,
];

const corsOptions = {
  origin: (origin, callback) => {
    // Permite curl/Postman o peticiones server-to-server sin Origin
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origen no permitido por CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Content-Disposition'],
};

servidor.use(cors(corsOptions));
servidor.options('*', cors(corsOptions));


//servidor.use(cors());

// Configuración de CORS
/*servidor.use(cors({
  origin: 'http://localhost:3000', // Tu puerto de React
  credentials: true,
  exposedHeaders: ['Content-Disposition'] // 👈 ¡CLAVE! Permite al navegador leer el archivo adjunto
}));*/

//Middlewares para resolver los datos que viene por el Post
//Si viene por un Json o si viene de un formulario (Form)
/*servidor.use(express.json())
servidor.use(express.urlencoded({ extended: true }))*/
// Línea 36: Aumentamos el límite de tamaño permitido
servidor.use(express.json({ limit: '50mb' }));
servidor.use(express.urlencoded({ limit: '50mb', extended: true }));
//console.log(routerLogin)

//Middlewares para los routers
servidor.use('/', routerLogin)
servidor.use('/api/localidades', routerApiLocalidades)
servidor.use('/api/provincias', routerApiProvincias)
servidor.use('/api/paises', routerApiPaises)
servidor.use('/api/nacionalidades', routerApiNacionalidades)
servidor.use('/api/documentos', routerApiDocumentos)
servidor.use('/api/desercion', routerApiDesercion)
servidor.use('/api/ocupacion', routerApiOcupacion)
servidor.use('/api/estudio', routerApiEstudio)
servidor.use('/api/tipoallegado', routerApiTipoAllegado)
servidor.use('/api/images', routerImage)
servidor.use('/api/persons', routerApiPersons)
servidor.use('/api/personsconfiltro', routerApiPersons)
servidor.use('/api/alumnos', routerApiAlumnos)
servidor.use('/api/academica', routerApiAcademica)
servidor.use('/api/pagos', routerApiPagos)
servidor.use('/api/escuela', routerApiEscuela)
servidor.use('/api/', routerApiAfip)
servidor.use('/api/parametros', routerApiParametros)
servidor.use('/api/usuarios', routerApiUsuarios)
servidor.use('/api/reportes', routerApiReportes)
servidor.use('/api/notificaciones', routerApiNotificaciones)
//servidor.use(express.static('public'));
//servidor.use('/public', express.static('public'));
//const __filename = fileURLToPath(import.meta.url);
// Asegura que apunte siempre a la carpeta public de tu backend
// 3. Servir imágenes de forma directa (ej: /img/usuarios/...)
servidor.use(express.static(publicPath));

// 4. Servir imágenes con prefijo por compatibilidad (ej: /public/img/usuarios/...)
servidor.use('/public', express.static(publicPath));

servidor.use("/api/archivos-debito", archivoDebitoRoutes);
servidor.use('/api/marcadores', routerApiMarcadores)

//multer
multer_function()

//Si viene de una ruta no implementada
servidor.all('*', (req, res) => {
  res.status(404).json({error: "404", descripcion: "ruta " + req.url + " método " + req.method + " no implementado"})
})


const yargs = parseArgs(process.argv.slice(2))

const argv = yargs.alias({p: 'port'}).default({port: PUERTO_POR_DEFECTO}).argv

const puerto = argv.port



function conectar() {
  return new Promise((resolve, reject) => {
    const servidorConectado = servidor.listen(puerto, () => {
      resolve(servidorConectado)
    })
  })
}



export default conectar















