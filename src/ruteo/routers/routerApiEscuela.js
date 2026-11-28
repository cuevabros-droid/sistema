import express from 'express';
import { controllerEscuela } from '../controllers/controllerEscuela.js';
import { controllerEscuelas } from '../controllers/controllerEscuela.js';
import { controllerEscuelaPost } from '../controllers/controllerEscuela.js';
import { controllerEscuelaPut } from '../controllers/controllerEscuela.js';
import { controllerEscuelaDelete } from '../controllers/controllerEscuela.js';
import  { autenticacion } from '../../negocio/middlewares/autenticacion.js';
import upload from '../../negocio/utils/multer.js'; // O la ruta donde tengas configurado multer


const routerApiEscuela = express.Router();

routerApiEscuela.get('/', autenticacion, controllerEscuela); 
routerApiEscuela.post('/', autenticacion, controllerEscuelaPost); 
routerApiEscuela.delete('/:id', autenticacion, controllerEscuelaDelete); 
routerApiEscuela.put('/:id', autenticacion, controllerEscuelaPut); 
routerApiEscuela.get('/todas', autenticacion, controllerEscuelas); 

// Ruta dedicada para subir el logo (igual a /upload-imagen en routerApiUsuarios.js)
routerApiEscuela.post('/upload-logo', upload.single('imagen'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No se subió ningún archivo' });
    }
    // Devolvé exactamente el mismo formato que devolvés en routerApiUsuarios.js (líneas 37-40)
    res.json({ url: req.file.path.replace(/\\/g, '/').replace('public/', '') });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


export default routerApiEscuela;

