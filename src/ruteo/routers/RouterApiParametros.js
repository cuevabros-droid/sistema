import express from 'express';
import { controladorParametros } from '../controllers/controllerParametros.js';
import { controladorParametrosPost } from '../controllers/controllerParametros.js';
import { controladorParametrosPut } from '../controllers/controllerParametros.js';
import { controladorParametrosDelete } from '../controllers/controllerParametros.js';
import  { autenticacion } from '../../negocio/middlewares/autenticacion.js';


const routerApiParametros = express.Router();


routerApiParametros.get('/', autenticacion, controladorParametros); 
routerApiParametros.post('/', autenticacion, controladorParametrosPost); 
routerApiParametros.put('/:id', autenticacion, controladorParametrosPut); 
routerApiParametros.delete('/:id', autenticacion, controladorParametrosDelete); 


export default routerApiParametros;