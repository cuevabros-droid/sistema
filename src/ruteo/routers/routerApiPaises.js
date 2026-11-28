import express from 'express';
import { controllerPaises } from '../controllers/controllerPaises.js';


const routerApiPaises = express.Router();

routerApiPaises.get('/', controllerPaises); 


export default routerApiPaises;

