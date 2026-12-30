import express from 'express';
import { controllerNotificaciones } from '../controllers/controllerNotificaciones.js';
import  { autenticacion } from '../../negocio/middlewares/autenticacion.js';


const routerApiNotificaciones = express.Router();

routerApiNotificaciones.get('/', autenticacion, controllerNotificaciones); 


export default routerApiNotificaciones;

