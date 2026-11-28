import  {ContainerPg}  from '../../../daos/container/containerPg.js'


const pg = new ContainerPg

    export async function listarProvincias() {
        try {
          const resul = await pg.getProvincias()
          return resul
        } catch (error) {
            throw error
        }       
    }
    