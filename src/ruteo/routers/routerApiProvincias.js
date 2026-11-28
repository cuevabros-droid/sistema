import express from 'express';
import { controllerProvincias } from '../controllers/controllerProvincias.js';


const routerApiProvincias = express.Router();

routerApiProvincias.get('/', controllerProvincias); 


export default routerApiProvincias;

