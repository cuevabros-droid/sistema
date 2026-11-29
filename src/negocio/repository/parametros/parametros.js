import  {ContainerPg}  from '../../../daos/container/containerPg.js'


const pg = new ContainerPg

    export async function parametros(id) {
        try {
          const resul = await pg.parametros(id)
          return resul
        } catch (error) {
            throw error
        }       
       
    }


    export async function createParametro(body) {
        try {
            const resul = await pg.createParametro(body)
            return resul
        } catch (error) {
            throw error
        }       
    }
    
    
    export async function updateParametro(objeto) {
        try {
    
        const resul = await pg.updateParametro(objeto)
    
        if (resul ==  []){
            return null
        } else 
            return resul
        } catch (error) {
            throw error
        }       
    }
    
    
    export async function deleteParametro(objeto) {
        try {
    
        const resul = await pg.deleteParametro(objeto)
    
        if (resul ==  []){
            return null
        } else 
            return resul
        } catch (error) {
            throw error
        }       
    }
        
    