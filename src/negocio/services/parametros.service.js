import { parametros } from "../repository/parametros/parametros.js";
import { createParametro } from "../repository/parametros/parametros.js";
import { updateParametro } from "../repository/parametros/parametros.js";
import { deleteParametro } from "../repository/parametros/parametros.js";


class ParametrosService {

  async parametros(id) {
    const lista = await parametros(id);
    return lista;
  }


  async crearParametro(body) {
    const lista = await createParametro(body)
    return lista
  }
  
  
  async updateParametro(objeto) {
    try {
      const lista = await updateParametro(objeto)
      return lista  
    } catch (error) {
      throw error
      }
  } 
  
  async deleteParametro(objeto) {
    try {
      const lista = await deleteParametro(objeto)
      return lista  
    } catch (error) {
      throw error
    }
  } 

}

export const parametrosService = new ParametrosService();
