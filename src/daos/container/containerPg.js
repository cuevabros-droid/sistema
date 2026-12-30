import { pool } from "../../daos/db/pgClient.js";
import { format } from "date-fns";
import enviarMail from "../../negocio/utils/nodemailer.js";
import crypto from "crypto"; // o const crypto = require("crypto");


// Helper para lanzar errores HTTP controlados hacia el controlador
function crearErrorValidacion(mensaje, statusCode = 409) {
  const err = new Error(mensaje);
  err.statusCode = statusCode;
  return err;
}


function cifrarClaveEmail(textoPlano) {
  if (!textoPlano) return null;

  const claveSecreta = process.env.EMAIL_SECRET_KEY || process.env.SALTEV || "clave_por_defecto_cambiar";
  const key = crypto.createHash("sha256").update(String(claveSecreta)).digest(); // 32 bytes para AES-256
  const iv = crypto.randomBytes(12); // recomendado para GCM

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encriptado = Buffer.concat([cipher.update(textoPlano, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encriptado.toString("hex")}`;
}

class ContainerPg {

  //ACTUALIZA DATOS DE UNA PERSONA
  async updatePersons(objeto, id) {
    if (objeto.es_alumno === "S") objeto.usuario = null;

    try {
      await pool.query("BEGIN");
      const fechaActual = format(new Date(), "yyyy-MM-dd HH:mm:ss");
      const objetoBuscado = await pool.query(
        `update persona set apellidos = $2, nombres = $3, fecha_nacimiento = $4, id_localidad_nacimiento = $5, id_localidad_residencia = $6, id_nacionalidad = $7, correo_electronico = $8, activo = $9, es_alumno = $10, usuario = $11, recibe_notif_x_correo = $12, telefono = $13, fecha_ultima_modificacion = $14, usuario_ultima_modificacion = $15 where id_persona=$1`,
        [
          id,
          objeto.apellidos,
          objeto.nombres,
          objeto.fecha_nacimiento,
          objeto.id_localidad_nacimiento,
          objeto.id_localidad_residencia,
          objeto.id_nacionalidad,
          objeto.correo_electronico,
          objeto.activo,
          objeto.es_alumno,
          objeto.usuario,
          objeto.recibe_notif_x_correo,
          objeto.telefono,
          fechaActual,
          objeto.usuario_sistema,
        ],
      );
      const objetoBuscado2 = await pool.query(
        `update persona_sexo set id_sexo = $2, usuario_ultima_modificacion = $3, fecha_ultima_modificacion = $4 where id_persona=$1`,
        [id, objeto.id_sexo, objeto.usuario_sistema, fechaActual],
      );
      await pool.query("COMMIT");
      return (objetoBuscado, objetoBuscado2);
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

  //ACTUALIZA EL ESTADO DE UNA PERSONA (ELIMINA)
  async updatePersonsEstado(objeto) {
    try {
      await pool.query("BEGIN");
      const fechaActual = format(new Date(), "yyyy-MM-dd HH:mm:ss");
      const objetoBuscado = await pool.query(
        `update persona set activo = $2, fecha_ultima_modificacion = $3, usuario_ultima_modificacion = $4 where id_persona=$1`,
        [objeto.id, "B", fechaActual, objeto.usuario_sistema],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

async getAll(id_establecimiento) {
  try {
    const params = [];
    // 1. Permite activo NULL o distinto de 'B'
    let where = "WHERE (persona.activo IS NULL OR persona.activo <> 'B')";
    let joinAlumno = "LEFT JOIN alumno ON alumno.id_persona = persona.id_persona";

    if (id_establecimiento) {
      params.push(id_establecimiento);
      joinAlumno += ` AND alumno.id_establecimiento = $${params.length}`;
      // 2. Acepta si tiene registro en la tabla alumno O si persona.es_alumno es 'S'
      where += ` AND (alumno.id_alumno IS NOT NULL OR persona.es_alumno = 'S')`;
    } else {
      where += ` AND persona.es_alumno = 'S'`;
    }

    const objetoBuscado = await pool.query(` SELECT * FROM (
          SELECT DISTINCT ON (persona.id_persona) 
              persona.*, 
              persona_tipo_documento.id_tipo_documento, 
              persona_tipo_documento.numero, 
              td.nombre_corto,
              alumno.id_alumno,
              regular,
              motivo_desercion.nombre AS motivo_desercion,
              alumno_datos_cursada.id_grado as id_grado,
              grado.nombre as grado,
              grado.id_nivel as id_nivel,
              nivel.nombre as nivel        
          FROM persona 
          -- 3. AMBOS deben ser LEFT JOIN para no descartar personas sin documento
          LEFT JOIN persona_tipo_documento ON persona.id_persona = persona_tipo_documento.id_persona 
          LEFT JOIN tipo_documento td ON td.id_tipo_documento = persona_tipo_documento.id_tipo_documento
          ${joinAlumno}
          LEFT JOIN motivo_desercion ON motivo_desercion.id_motivo_desercion = alumno.id_motivo_desercion
          LEFT JOIN alumno_datos_cursada ON alumno_datos_cursada.id_alumno = alumno.id_alumno
          LEFT JOIN grado ON grado.id_grado = alumno_datos_cursada.id_grado
          LEFT JOIN nivel ON nivel.id_nivel = grado.id_nivel
          ${where} 
          ORDER BY 
              persona.id_persona, 
              CASE WHEN persona_tipo_documento.id_tipo_documento = 8 THEN 0 ELSE 1 END ASC, 
              persona_tipo_documento.fecha_alta ASC
      ) subconsulta 
      ORDER BY apellidos ASC, nombres ASC; `, params);

    return objetoBuscado.rows;
  } catch (error) {
    throw error;
  }
}

  async getAllById(id) {
    try {
      const objetoBuscado = await pool.query(
        `select persona.*, persona_sexo.id_sexo from persona, persona_sexo where persona.id_persona = persona_sexo.id_persona and persona.id_persona=$1`,
        [id],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getAllAlumnosById(id, id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
        `select persona.*, alumno.* from persona, alumno where persona.id_persona = alumno.id_persona and persona.id_persona=$1 and alumno.id_establecimiento=$2`,
        [id, id_establecimiento],
      );

      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  
async getAllWithFilters(filtros = {}) {
  const { 
    search, 
    esAlumno, 
    esTutor, 
    estado, 
    incluirSaldo,
    idNivel,
    idGrado,
    idDivision,
    identidadeducativa 
  } = filtros;

  // 1. Excluir dados de baja ('B') pero permitir NULLs, y requerir un documento de identidad válido (descarta registros prueba/vacíos)
  const conditions = [
    "persona.activo IS DISTINCT FROM 'B'",
    "NULLIF(TRIM(persona_tipo_documento.numero), '') IS NOT NULL"
  ];
  const params = [];

  let joinAlumno = "LEFT JOIN alumno ON alumno.id_persona = persona.id_persona";
  let paramEntidad = null;

  if (identidadeducativa) {
    params.push(identidadeducativa);
    paramEntidad = `$${params.length}`;
    joinAlumno += ` AND alumno.id_establecimiento = ${paramEntidad}`;
  }

  if (search && search.trim() !== "") {
    params.push(`%${search.trim()}%`);
    const paramIndex = `$${params.length}`;

    conditions.push(`(
      persona.apellidos ILIKE ${paramIndex} OR 
      persona.nombres ILIKE ${paramIndex} OR 
      persona_tipo_documento.numero ILIKE ${paramIndex}
    )`);
  }

  if (String(esAlumno) === "true") {
    conditions.push(`alumno.id_alumno IS NOT NULL`);
  }

  if (String(esTutor) === "true") {
    // 2. Contemplar 'N' y NULL para alinearlo con la tabla 'persona'
    conditions.push(`(persona.es_alumno = 'N' OR persona.es_alumno IS NULL)`);
    if (paramEntidad) {
      conditions.push(`EXISTS (
        SELECT 1 FROM persona_allegado pa 
        INNER JOIN alumno al ON pa.id_alumno = al.id_alumno 
        WHERE pa.id_persona = persona.id_persona 
          AND al.id_establecimiento = ${paramEntidad}
      )`);
    }
  }

  if (paramEntidad && String(esAlumno) !== "true" && String(esTutor) !== "true") {
    conditions.push(`(
      alumno.id_alumno IS NOT NULL 
      OR EXISTS (
        SELECT 1 FROM persona_allegado pa 
        INNER JOIN alumno al ON pa.id_alumno = al.id_alumno 
        WHERE pa.id_persona = persona.id_persona 
          AND al.id_establecimiento = ${paramEntidad}
      )
    )`);
  }

  if (String(esAlumno) === "true" && estado === "activo") {
    conditions.push(`alumno.regular = 'S'`);
  } else if (String(esAlumno) === "true" && estado === "pasivo") {
    conditions.push(`alumno.regular = 'N'`);
  }

  if (idNivel && idNivel !== "") {
    params.push(idNivel);
    conditions.push(`nivel.id_nivel = $${params.length}`);
  }

  if (idGrado && idGrado !== "") {
    params.push(idGrado);
    conditions.push(`alumno_datos_cursada.id_grado = $${params.length}`);
  }

  if (idDivision && idDivision !== "") {
    params.push(idDivision);
    conditions.push(`(alumno_datos_cursada.id_division = $${params.length} OR divisiones.id_division = $${params.length})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const debeCalcularSaldo = String(incluirSaldo) === "true";

  const selectDeudaFields = debeCalcularSaldo 
    ? `, COALESCE(deuda.cantidad_cuotas_adeudadas, 0) AS cantidad_cuotas_adeudadas, COALESCE(deuda.saldo_total, 0) AS saldo_total`
    : '';

  const joinDeudaQuery = debeCalcularSaldo 
    ? `
        LEFT JOIN (
            SELECT 
                acc.id_alumno,
                COUNT(DISTINCT acc.id_alumno_cc) AS cantidad_cuotas_adeudadas,
                SUM(tcc.importe) AS saldo_total
            FROM transaccion_cuenta_corriente tcc
            INNER JOIN alumno_cuenta_corriente acc ON acc.id_alumno_cc = tcc.id_alumno_cc
            GROUP BY acc.id_alumno
            HAVING SUM(tcc.importe) > 0
        ) deuda ON deuda.id_alumno = alumno.id_alumno
      `
    : '';

  try {
    const query = `
    SELECT * FROM (
        SELECT DISTINCT ON (persona.id_persona) 
            persona.*, 
            persona_tipo_documento.id_tipo_documento, 
            persona_tipo_documento.numero, 
            td.nombre_corto,
            alumno.id_alumno,
            regular,
            motivo_desercion.nombre AS motivo_desercion,
            alumno_datos_cursada.id_grado AS id_grado,
            grado.nombre AS nombre_grado,
            nivel.id_nivel AS id_nivel,
            nivel.nombre AS nombre_nivel,
            COALESCE(alumno_datos_cursada.id_division, divisiones.id_division) AS id_division,
            COALESCE(divisiones.division, alumno_datos_cursada.division) AS division
            ${selectDeudaFields}
        FROM persona 
        -- 3. LEFT JOIN para no descartar personas sin documento vinculado en la tabla secundaria
        LEFT JOIN persona_tipo_documento ON persona.id_persona = persona_tipo_documento.id_persona 
        LEFT JOIN tipo_documento td ON td.id_tipo_documento = persona_tipo_documento.id_tipo_documento
        ${joinAlumno}
        LEFT JOIN motivo_desercion ON motivo_desercion.id_motivo_desercion = alumno.id_motivo_desercion
        
        LEFT JOIN LATERAL (
            SELECT adc.*
            FROM alumno_datos_cursada adc
            WHERE adc.id_alumno = alumno.id_alumno
            ORDER BY adc.anio_cursada DESC 
            LIMIT 1
        ) alumno_datos_cursada ON true

        ${joinDeudaQuery}

        LEFT JOIN grado ON grado.id_grado = alumno_datos_cursada.id_grado
        LEFT JOIN nivel ON nivel.id_nivel = grado.id_nivel
        LEFT JOIN divisiones ON (
            divisiones.id_division = alumno_datos_cursada.id_division 
            OR LOWER(TRIM(divisiones.division)) = LOWER(TRIM(alumno_datos_cursada.division))
        )
    ${whereClause}
        ORDER BY 
            persona.id_persona, 
            CASE WHEN persona_tipo_documento.id_tipo_documento = 8 THEN 0 ELSE 1 END ASC, 
            persona_tipo_documento.fecha_alta ASC
    ) subconsulta 
    ORDER BY apellidos ASC, nombres ASC;
    `;

    const objetoBuscado = await pool.query(query, params);
    return objetoBuscado.rows;
  } catch (error) {
    console.error("Error en getAllWithFilters:", error);
    throw error;
  }
}


  async getLocalidades() {
    try {
      const objetoBuscado = await pool.query(`select * from localidad`);
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getProvincias() {
    try {
      const objetoBuscado = await pool.query(`select * from provincia`);
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }


  async getDesercion() {
    try {
      const objetoBuscado = await pool.query(`select * from motivo_desercion`);
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getNacionalidades() {
    try {
      const objetoBuscado = await pool.query(`select * from nacionalidad`);
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }


  async getPaises() {
    try {
      const objetoBuscado = await pool.query(`select * from pais order by nombre`);
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }


  async getDocumentos() {
    try {
      const objetoBuscado = await pool.query(
        `select * from tipo_documento order by jerarquia`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getOcupaciones() {
    try {
      const objetoBuscado = await pool.query(
        `select * from ocupacion order by id_ocupacion`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getEstudios() {
    try {
      const objetoBuscado = await pool.query(
        `select * from estudio_alcanzado order by id_estudio_alcanzado`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getTiposAllegado() {
    try {
      const objetoBuscado = await pool.query(
        `select * from tipo_allegado order by id_tipo_allegado`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getDocumentosPersona(id) {
    try {
      const objetoBuscado = await pool.query(
        `select * from persona_tipo_documento where id_persona = $1`,
        [id],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

    async getMarcadores() {
    try {
      const objetoBuscado = await pool.query(`select * from marcadoresmapa`);
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }


  async actualizarDocumentoPersona(objeto) {
    try {
      await pool.query("BEGIN");
      const objetoBuscado = await pool.query(
        `update persona_tipo_documento set id_tipo_documento = $2, numero = $3, activo = $4 where id_persona_tipo_documento=$1`,
        [
          objeto.id_persona_tipo_documento,
          objeto.id_tipo_documento,
          objeto.numero,
          objeto.activo,
        ],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

  async eliminarDocumentoPersona(id) {
    try {
      await pool.query("BEGIN");
      const objetoBuscado = await pool.query(
        `delete from persona_tipo_documento where id_persona_tipo_documento=$1`,
        [id],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

async registrarDocumentoPersona(objeto) {
    const fecha_alta = format(new Date(), "yyyy-MM-dd HH:mm:ss");

    try {
      await pool.query("BEGIN");

      // Si viene id_persona_tipo_documento, actualizamos directamente
      if (objeto.id_persona_tipo_documento) {
        const resUpdate = await pool.query(
          `UPDATE persona_tipo_documento 
           SET id_tipo_documento = $2, numero = $3, activo = $4 
           WHERE id_persona_tipo_documento = $1 
           RETURNING *;`,
          [
            objeto.id_persona_tipo_documento,
            objeto.id_tipo_documento,
            objeto.numero,
            objeto.activo || 'S',
          ]
        );
        await pool.query("COMMIT");
        return resUpdate.rows;
      }

      // Si no viene el ID de la relación, hacemos UPSERT por la restricción única
      const query = `
        INSERT INTO persona_tipo_documento (
            id_persona, id_tipo_documento, numero, activo, 
            fecha_alta, usuario_alta
        ) 
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT ON CONSTRAINT persona_documento_uq
        DO UPDATE SET
            numero = EXCLUDED.numero,
            activo = EXCLUDED.activo
        RETURNING *;
      `;

      const valores = [
        objeto.id_persona,
        objeto.id_tipo_documento,
        objeto.numero,
        objeto.activo || 'S',
        fecha_alta,
        objeto.usuario_sistema,
      ];

      const resultado = await pool.query(query, valores);
      await pool.query("COMMIT");
      return resultado.rows;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

  
  //ALTA
  async createPerson(objeto) {
    // Formato estándar de base de datos sin offset de zona horaria
    const fechaActual = format(new Date(), "yyyy-MM-dd HH:mm:ss");
    // Resultado: "2026-05-25 14:20:00"

    const query = `
        INSERT INTO persona (
            apellidos, nombres, fecha_nacimiento, id_localidad_nacimiento, 
            id_localidad_residencia, id_nacionalidad, correo_electronico, activo, 
            es_alumno, usuario, recibe_notif_x_correo, telefono, 
            fecha_alta, usuario_alta, fecha_ultima_modificacion, usuario_ultima_modificacion
        ) 
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        RETURNING *;
        `;

    const querysexo = `
        INSERT INTO persona_sexo (
            id_persona, id_sexo, activo, 
            fecha_alta, usuario_alta, fecha_ultima_modificacion, usuario_ultima_modificacion
        ) 
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *;
        `;

    const valores = [
      objeto.apellidos,
      objeto.nombres,
      objeto.fecha_nacimiento,
      parseInt(objeto.id_localidad_nacimiento),
      parseInt(objeto.id_localidad_residencia),
      parseInt(objeto.id_nacionalidad),
      objeto.correo_electronico,
      objeto.activo,
      objeto.es_alumno,
      objeto.usuario,
      objeto.recibe_notif_x_correo,
      objeto.telefono,
      fechaActual, //LOCALTIMESTAMP,                  // Fecha alta
      objeto.usuario_sistema, // Usuario alta
      fechaActual, //LOCALTIMESTAMP,                  // Fecha modif
      objeto.usuario_sistema, // Usuario modif
    ];

    try {
      console.log("Intentando ejecutar la consulta con los valores:", valores);

      await pool.query("BEGIN");

      // 1. Insertar la persona
      const resultado = await pool.query(query, valores);
      const personaCreada = resultado.rows[0]; // Aquí está el id_persona generado

      // 2. Preparar valores e insertar el sexo usando el id recién obtenido
      const valoressexo = [
        personaCreada.id_persona, // 🌟 Id correcto obtenido del RETURNING *
        objeto.id_sexo,
        "S",
        fechaActual,
        objeto.usuario_sistema,
        fechaActual,
        objeto.usuario_sistema,
      ];

      const resultadosexo = await pool.query(querysexo, valoressexo);

      await pool.query("COMMIT");

      console.log("Datos que Postgres dice haber guardado:", personaCreada);

      // 🌟 CORREGIDO: Devolvemos la fila completa de la persona.
      // Al llevar 'id_persona', el frontend lo leerá automáticamente.
      return personaCreada;
    } catch (error) {
      await pool.query("ROLLBACK");
      console.error("❌ Error al insertar en Postgres:", error);
      throw error;
    }
  }

  //ALTA
  async createAlumno(objeto) {
    // Formato estándar de base de datos sin offset de zona horaria
    // const fechaActual = format(new Date(), 'yyyy-MM-dd HH:mm:ss');
    // Resultado: "2026-05-25 14:20:00"

    if (objeto.regular === "S") objeto.id_motivo_desercion = null;
    else objeto.id_motivo_desercion = parseInt(objeto.id_motivo_desercion);

    const query = `
        INSERT INTO alumno (
            id_persona, legajo, extranjero, regular, 
            id_motivo_desercion, es_celiaco, direccion_calle, direccion_numero, 
            direccion_piso, direccion_depto, id_medio_pago_inscripcion, paga_inscripcion_en_cuotas, 
            id_establecimiento
        ) 
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING *;
        `;

    const valores = [
      objeto.id_persona,
      objeto.legajo,
      objeto.extranjero,
      objeto.regular,
      objeto.id_motivo_desercion,
      objeto.es_celiaco,
      objeto.direccion_calle,
      objeto.direccion_numero,
      objeto.direccion_piso,
      objeto.direccion_depto,
      null, //parseInt(objeto.id_medio_pago_inscripcion),
      "N", //objeto.paga_inscripcion_en_cuotas,
      parseInt(objeto.id_establecimiento),
    ];

    try {
      console.log("Intentando ejecutar la consulta con los valores:", valores);

      await pool.query("BEGIN");

      // 1. Insertar el alumno
      const resultado = await pool.query(query, valores);
      const alumnoCreado = resultado.rows[0]; // Aquí está el id_alumno generado

      await pool.query("COMMIT");

      console.log("Datos que Postgres dice haber guardado:", alumnoCreado);

      // 🌟 CORREGIDO: Devolvemos la fila completa de la persona.
      // Al llevar 'id_persona', el frontend lo leerá automáticamente.
      return alumnoCreado;
    } catch (error) {
      await pool.query("ROLLBACK");
      console.error("❌ Error al insertar en Postgres:", error);
      throw error;
    }
  }

  //ACTUALIZA DATOS DE UNA PERSONA
  async updateAlumnos(objeto) {
    if (objeto.regular === "S") objeto.id_motivo_desercion = null;

    try {
      await pool.query("BEGIN");
      // const fechaActual = format(new Date(), 'yyyy-MM-dd HH:mm:ss');
      const resultadoBusqueda = await pool.query(
        `select id_alumno from alumno where id_persona=$1 and id_establecimiento=$2`,
        [objeto.id_persona, objeto.id_establecimiento],
      );

      // Verificamos si el alumno existe antes de continuar
      if (resultadoBusqueda.rows.length === 0) {
        console.log("No se encontró el alumno. Cancelando operación.");
        await pool.query("ROLLBACK"); // Cancelamos la transacción
        return null;
      }

      const id_alumno = resultadoBusqueda.rows[0].id_alumno;

      const objetoBuscado = await pool.query(
        `update alumno set legajo = $2, extranjero = $3, regular = $4, id_motivo_desercion = $5, es_celiaco = $6, direccion_calle = $7, direccion_numero = $8, direccion_piso = $9, direccion_depto = $10 where id_alumno=$1`,
        [
          id_alumno,
          objeto.legajo,
          objeto.extranjero,
          objeto.regular,
          objeto.id_motivo_desercion,
          objeto.es_celiaco,
          objeto.direccion_calle,
          objeto.direccion_numero,
          objeto.direccion_piso,
          objeto.direccion_depto,
        ],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;  
    }
  }

async getAlumnosPorUsuario(usuario) {
    try {
      const objetoBuscado = await pool.query(
        `SELECT
            COALESCE(P.id_persona, U.id_persona) AS id_persona_tutor,
            CONCAT(P.apellidos, ' ', P.nombres) AS Tutor,
            U.usuario,
            a.id_alumno,
            PAlumno.id_persona AS id_persona,
            a.legajo,
            CONCAT(PAlumno.apellidos, ' ', PAlumno.nombres) AS NombreAlumno,
            COALESCE(td.numero, '') AS dni_alumno,
            COALESCE(td.numero, '') AS dni,
            g.nombre AS Grado,
            ee.identidadeducativa,
            ee.entidadeducativa,
            ee.entidadeducativa AS NombreInstitucion,
            ee.logo AS LogoInstitucion,
            COALESCE(R1.CantCuotasAdeudadas, 0) AS CantCuotasAdeudadas,
            COALESCE(R1.SaldoAdeudado, 0) AS SaldoAdeudado
        FROM Usuarios U
        LEFT JOIN Persona P ON (P.usuario = U.usuario OR (U.id_persona IS NOT NULL AND P.id_persona = U.id_persona))
        INNER JOIN persona_allegado pa ON (
            (P.id_persona IS NOT NULL AND pa.id_persona = P.id_persona)
            OR (U.id_persona IS NOT NULL AND pa.id_persona = U.id_persona)
            OR (U.id_persona IS NOT NULL AND pa.id_alumno IN (SELECT a2.id_alumno FROM alumno a2 WHERE a2.id_persona = U.id_persona))
        )
        INNER JOIN alumno A ON A.id_alumno = pa.id_alumno
        INNER JOIN persona PAlumno ON PAlumno.id_persona = a.id_persona
        LEFT JOIN (
            SELECT td1.id_persona, td1.numero,
                   ROW_NUMBER() OVER (
                       PARTITION BY td1.id_persona 
                       ORDER BY CASE WHEN td1.id_tipo_documento = 8 THEN 0 ELSE 1 END ASC, td1.id_persona_tipo_documento ASC
                   ) AS rn
            FROM persona_tipo_documento td1
        ) td ON td.id_persona = PAlumno.id_persona AND td.rn = 1
        LEFT JOIN entidades_educativas ee ON ee.identidadeducativa = a.id_establecimiento
        LEFT JOIN (
            SELECT id_alumno, MAX(id_grado) AS ultGrado
            FROM alumno_datos_cursada
            GROUP BY id_alumno
        ) AS adc ON adc.id_alumno = a.id_alumno
        LEFT JOIN grado g ON g.id_grado = adc.ultGrado
        LEFT JOIN (
            SELECT
                t.id_alumno,
                COALESCE(COUNT(*), 0) AS CantCuotasAdeudadas,
                COALESCE(SUM(t.SaldoAdeudado), 0) AS SaldoAdeudado
            FROM (
                SELECT
                    acc.id_alumno,
                    acc.id_alumno_cc,
                    SUM(tc.importe) AS SaldoAdeudado
                FROM alumno_cuenta_corriente acc
                INNER JOIN transaccion_cuenta_corriente tc
                    ON tc.id_alumno_cc = acc.id_alumno_cc
                GROUP BY acc.id_alumno, acc.id_alumno_cc
                HAVING SUM(tc.importe) > 0
            ) t
            GROUP BY t.id_alumno
        ) AS R1 ON R1.id_alumno = a.id_alumno
        WHERE (pa.activo IS NULL OR pa.activo = 'S' OR pa.activo = 's' OR pa.activo::text = 'true' OR pa.activo != 'N')
          AND (P.activo IS NULL OR P.activo = 'S' OR P.activo = 's' OR P.activo::text = 'true' OR P.activo != 'N')
          AND u.usuario = $1
        ORDER BY ee.entidadeducativa, PAlumno.apellidos, PAlumno.nombres`,
        [usuario],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

async getSaldosPorAlumno(id) {
  const parametro = 'fecha_desde_listado_cuenta_corriente';
  const fecha = await pool.query(`SELECT valor FROM parametros_sistema WHERE parametro = $1`, [parametro]);
  
  if (!fecha.rows || fecha.rows.length === 0) {
    throw new Error('No se encontró el parámetro fecha_desde_listado_cuenta_corriente.');
  }

  const getStartOfYear = (f) => `${f}-01-01 00:00:00`;
  const fecha_inicio = getStartOfYear(fecha.rows[0].valor);

  const parametro2 = 'criterio_generacion_cuota';
  const orden = await pool.query(`SELECT valor FROM parametros_sistema WHERE parametro = $1`, [parametro2]);

  if (!orden.rows || orden.rows.length === 0) {
    throw new Error('No se encontró el parámetro criterio_generacion_cuota.');
  }

  const tipoOrden = orden.rows[0].valor;

  // 1. Diccionario de ordenamientos seguros
  const opcionesOrden = {
    ultima_generada: `
      acc.id_alumno_cc ASC, 
      tcc.fecha_transaccion ASC,
      tcc.id_transaccion_cc ASC
    `,
    cuota: `Anio ASC, Cuota ASC, tcc.fecha_transaccion ASC`,
    alfabetico: `acc.descripcion ASC, tcc.fecha_transaccion ASC`,
    fecha_transaccion: `tcc.fecha_transaccion ASC, tcc.id_transaccion_cc ASC`
  };

  const ordenSQL = opcionesOrden[tipoOrden] || opcionesOrden.ultima_generada;

  try {
    const objetoBuscado = await pool.query(
      `SELECT  
        tcc.id_transaccion_cc, 
        acc.id_alumno_cc, 
        MAX(tcc.id_estado_cuota) AS id_estado_cuota, 
        MAX(ec.nombre) AS estado_cuota,
        MAX(tcc.fecha_pago) AS fecha_pago, 
        MAX(tcc.fecha_respuesta_prisma) AS fecha_respuesta_prisma, 
        tcc.fecha_transaccion, 
        MAX(tcc.id_medio_pago) AS id_medio_pago, 
        MAX(mp.nombre) AS medio_pago,
        MAX(tcc.id_marca_tarjeta) AS id_marca_tarjeta, 
        MAX(tcc.id_motivo_rechazo1) AS id_motivo_rechazo1, 
        MAX(tcc.id_motivo_rechazo2) AS id_motivo_rechazo2, 
        MAX(tcc.codigo_error_debito) AS codigo_error_debito, 
        MAX(tcc.descripcion_error_debito) AS descripcion_error_debito, 
        MAX(tcc.descripcion_error_debito) AS motivo_rechazo,
        MAX(tcc.importe) AS importe,
        MAX(tcc.CAE) AS cae,
        MAX(g.nombre) AS Grado,  
        CONCAT(p.apellidos, ' ', p.nombres) AS NombreAlumno, 
        a.legajo,
        MAX(a.direccion_calle) || ' ' || MAX(a.direccion_numero) AS direccion_alumno,
        MAX(a.direccion_piso) AS direccion_piso,
        MAX(a.direccion_depto) AS direccion_depto,
        MAX(tcc.numero_comprobante) AS numero_comprobante, 
        MAX(tcc.numero_lote) AS numero_lote, 
        MAX(tcc.numero_autorizacion) AS numero_autorizacion, 
        MAX(tcc.punto_venta) AS punto_venta, 
        MAX(tcc.comprobante_tipo) AS comprobante_tipo, 
        MAX(tcc.comprobante_numero) AS comprobante_numero,
        MAX(mt.nombre) AS nombre_tarjeta,
        MAX(ee.entidadeducativa) AS entidad_educativa,
        MAX(ee.direccion) AS direccion,
        MAX(ee.numero) AS numero,
        MAX(ee.logo) AS logo,
        MAX(ee.cuit) AS cuit_institucion,
        MAX(RP.persona_allegada) AS persona_allegada,
        MAX(loc.nombre) AS localidad_nombre,
        MAX(prov.nombre) AS provincia_nombre,
        MAX(RP.cuit_tutor) AS cuil_tutor,         
        MAX(RP.id_tipo_documento_tutor) AS id_tipo_documento_tutor,
        MAX(param.ingresos_brutos) AS ingresos_brutos,
        MAX(param.condicion_iva) AS condicion_iva,
        MAX(param.inicio_actividades) AS inicio_actividades,

        -- Año asignado para la cuota/cargo
        CASE 
            WHEN UPPER(acc.descripcion) LIKE '%INSCRIP%' OR UPPER(acc.descripcion) LIKE '%MATERIAL%' 
                THEN TO_CHAR(acc.fecha_generacion_cc, 'YYYY')
            WHEN acc.cuota IS NULL OR TRIM(acc.cuota) = '' 
                THEN SUBSTRING(acc.descripcion FROM 20 FOR 4)
            ELSE RIGHT(acc.cuota, 4)
        END AS Anio,

        -- Identificador visual de la cuota
        CASE 
            WHEN UPPER(acc.descripcion) LIKE '%INSCRIP%' 
                THEN TO_CHAR(acc.fecha_generacion_cc, 'MM') || '_INS'
            WHEN UPPER(acc.descripcion) LIKE '%MATERIAL%' 
                THEN TO_CHAR(acc.fecha_generacion_cc, 'MM') || '_MAT'
            WHEN acc.cuota IS NULL OR TRIM(acc.cuota) = '' 
                THEN TO_CHAR(acc.fecha_generacion_cc, 'MM') || '_VAR'
            ELSE LEFT(acc.cuota, 2) 
        END AS Cuota,

        acc.descripcion AS Anio_Cuota,
        SUM(tcc.importe) AS SaldoCuota, 
        COALESCE(r2.SaldoTotal, 0) AS SaldoTotal  

      -- 1. Partimos desde el alumno
      FROM alumno a
      INNER JOIN persona p ON p.id_persona = a.id_persona

      -- 2. Conexión hacia su cuenta corriente y transacciones con LEFT JOIN
      LEFT JOIN alumno_cuenta_corriente acc ON acc.id_alumno = a.id_alumno
      LEFT JOIN transaccion_cuenta_corriente tcc 
             ON acc.id_alumno_cc = tcc.id_alumno_cc 
            AND tcc.fecha_transaccion >= $2::timestamp

      -- 3. Tablas auxiliares opcionales en LEFT JOIN
      LEFT JOIN marca_tarjeta mt ON tcc.id_marca_tarjeta = mt.id_marca_tarjeta
      LEFT JOIN public.medio_pago mp ON tcc.id_medio_pago = mp.id_medio_pago
      LEFT JOIN public.estado_cuota ec ON tcc.id_estado_cuota = ec.id_estado_cuota
      LEFT JOIN entidades_educativas ee ON ee.identidadeducativa = a.id_establecimiento
      LEFT JOIN localidad loc ON ee.localidad = loc.id_localidad
      LEFT JOIN provincia prov ON ee.provincia = prov.id_provincia

      -- Parámetros del sistema
      LEFT JOIN (
          SELECT 
              id_establecimiento,
              MAX(CASE WHEN LOWER(parametro) = 'iibb_institucion' THEN valor END) AS ingresos_brutos,
              MAX(CASE WHEN LOWER(parametro) = 'condicion_frente_iva_institucion' THEN valor END) AS condicion_iva,
              MAX(CASE WHEN LOWER(parametro) = 'fecha_inicio_actividades_institucion' THEN valor END) AS inicio_actividades
          FROM parametros_sistema 
          WHERE LOWER(parametro) IN ('iibb_institucion', 'condicion_frente_iva_institucion', 'fecha_inicio_actividades_institucion')
          GROUP BY id_establecimiento
      ) AS param ON param.id_establecimiento = a.id_establecimiento

      -- Tutor o allegado principal
      LEFT JOIN (
          SELECT 
              pa.id_alumno,
              per.apellidos || ', ' || per.nombres AS persona_allegada,
              tipdoc.numero AS cuit_tutor,
              tipdoc.id_tipo_documento AS id_tipo_documento_tutor,
              ROW_NUMBER() OVER (
                  PARTITION BY pa.id_alumno 
                  ORDER BY 
                      CASE 
                          WHEN tipdoc.id_tipo_documento = 7 THEN 1 
                          WHEN tipdoc.id_tipo_documento = 8 THEN 2 
                          ELSE 3 
                      END
              ) AS orden
          FROM persona_allegado pa
          INNER JOIN persona per ON per.id_persona = pa.id_persona
          LEFT JOIN persona_tipo_documento tipdoc ON tipdoc.id_persona = pa.id_persona
      ) RP ON RP.id_alumno = a.id_alumno AND RP.orden = 1

      -- Saldo total acumulado
      LEFT JOIN (
          SELECT id_alumno, SUM(tc.importe) AS SaldoTotal 
          FROM transaccion_cuenta_corriente tc
          INNER JOIN alumno_cuenta_corriente acc ON acc.id_alumno_cc = tc.id_alumno_cc    
          GROUP BY id_alumno
      ) AS r2 ON r2.id_alumno = a.id_alumno

      -- Último grado cursado
      LEFT JOIN (
          SELECT id_alumno, MAX(id_grado) AS ultGrado
          FROM alumno_datos_cursada
          GROUP BY id_alumno
      ) AS adc ON adc.id_alumno = a.id_alumno
      LEFT JOIN grado g ON g.id_grado = adc.ultGrado

      WHERE a.id_alumno = $1 

      GROUP BY 
          a.id_alumno,
          p.apellidos, 
          p.nombres, 
          a.legajo, 
          tcc.id_transaccion_cc, 
          tcc.fecha_transaccion, 
          acc.id_alumno_cc, 
          acc.cuota, 
          acc.descripcion,
          acc.fecha_generacion_cc,
          r2.SaldoTotal  

      ORDER BY ${ordenSQL};
      `,
      [id, fecha_inicio]
    );

    return objetoBuscado.rows;
  } catch (error) {
    throw error;
  }
}

  async getAlumnosPorId(id, id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
        `WITH AlumnoDocumentosPriorizados AS (
            SELECT  
                P.id_persona, 
                CONCAT(P.apellidos, ' ', P.nombres) AS nombre_tutor,
                P.usuario,
                a.id_alumno, 
                PAlumno.id_persona AS id_persona_alumno, -- <--- NUEVO: ID Persona del Alumno
                a.legajo, 
                CONCAT(PAlumno.apellidos, ' ', PAlumno.nombres) AS NombreAlumno,
                ta.nombre AS tipo_allegado_nombre,
                pa.tutor AS es_tutor,
                pa.activo,
                td.id_tipo_documento,
                td.numero,
                tdoc.nombre_corto,
                -- Particionamos por el ID del alumno para obtener 1 documento por cada alumno
                ROW_NUMBER() OVER (
                    PARTITION BY a.id_alumno 
                    ORDER BY 
                        CASE WHEN td.id_tipo_documento = 8 THEN 0 ELSE 1 END ASC,
                        td.id_persona_tipo_documento ASC
                ) AS rn
            FROM Persona P
            INNER JOIN persona_allegado pa ON pa.id_persona = P.id_persona
            INNER JOIN alumno A ON A.id_alumno = pa.id_alumno AND A.Regular = 'S'    
            INNER JOIN tipo_allegado ta ON pa.id_tipo_allegado = ta.id_tipo_allegado
            INNER JOIN persona PAlumno ON PAlumno.id_persona = a.id_persona
            -- JOIN con los documentos DEL ALUMNO (PAlumno):
            INNER JOIN persona_tipo_documento td ON PAlumno.id_persona = td.id_persona
            INNER JOIN tipo_documento tdoc ON td.id_tipo_documento = tdoc.id_tipo_documento
            WHERE pa.activo = 'S'
            AND P.activo = 'S' 
            AND P.es_alumno = 'N'
            AND P.id_persona = $1
            AND id_establecimiento = $2
        )
        SELECT 
            id_persona,
            nombre_tutor AS "Tutor",
            usuario,
            id_alumno,
            id_persona_alumno,     -- ID Persona del Alumno
            legajo,
            NombreAlumno,
            tipo_allegado_nombre AS nombre,
            es_tutor AS tutor,
            activo,
            id_tipo_documento,
            numero,
            nombre_corto
        FROM AlumnoDocumentosPriorizados
        WHERE rn = 1;
        `,
        [id, id_establecimiento],
      );
      return objetoBuscado.rows;
    } catch (error) {
      // 🌟 INTERCEPTAMOS EL ERROR DE NODE: Creamos un error de texto plano estático
      // Esto evita que pg-pool intente leer el stack trace roto de la librería
      const mensajeSeguro =
        error && error.message
          ? error.message
          : "Error inesperado en consulta SQL";
      throw new Error(`[DB Error] ${mensajeSeguro}`);
    }
  }

  async getTutoresPorId(id) {
    try {
      const objetoBuscado = await pool.query(
        `WITH AlumnoDocumentosPriorizados AS (
            SELECT  
                pa.id_persona_allegado,
                P.id_persona, 
                CONCAT(P.apellidos, ' ', P.nombres) AS nombre_tutor,
                P.usuario,
                ea.nombre AS nivel_estudio_tutor,     -- Nivel de estudio del tutor
                o.nombre AS ocupacion_tutor,          -- Ocupación del tutor
                a.id_alumno, 
                PAlumno.id_persona AS id_persona_alumno,
                a.legajo, 
                CONCAT(PAlumno.apellidos, ' ', PAlumno.nombres) AS NombreAlumno,
                ta.nombre AS tipo_allegado_nombre,
                pa.tutor AS es_tutor,
                pa.activo,
                td.id_tipo_documento,
                td.numero,
                tdoc.nombre_corto,
                -- Particionamos por el ID del tutor para obtener 1 documento por cada TUTOR de este alumno
                ROW_NUMBER() OVER (
                    PARTITION BY P.id_persona 
                    ORDER BY 
                        CASE WHEN td.id_tipo_documento = 8 THEN 0 ELSE 1 END ASC,
                        td.id_persona_tipo_documento ASC
                ) AS rn
            FROM Persona P
            INNER JOIN persona_allegado pa ON pa.id_persona = P.id_persona
            INNER JOIN alumno A ON A.id_alumno = pa.id_alumno --AND A.Regular = 'S'    
            INNER JOIN tipo_allegado ta ON pa.id_tipo_allegado = ta.id_tipo_allegado
            INNER JOIN persona PAlumno ON PAlumno.id_persona = a.id_persona
            -- JOIN con los documentos DEL TUTOR (P):
            INNER JOIN persona_tipo_documento td ON P.id_persona = td.id_persona
            INNER JOIN tipo_documento tdoc ON td.id_tipo_documento = tdoc.id_tipo_documento
            -- Nuevos JOINs para Estudio y Ocupación:
            LEFT JOIN estudio_alcanzado ea ON pa.id_estudio_alcanzado = ea.id_estudio_alcanzado  
            LEFT JOIN ocupacion o ON pa.id_ocupacion = o.id_ocupacion                        
            WHERE (pa.activo = 'S' OR pa.activo = 'N')
            AND P.activo = 'S'
            AND P.es_alumno = 'N'
            -- CAMBIO AQUÍ: Filtramos por el id_persona del ALUMNO
            AND PAlumno.id_persona = $1
        )
        SELECT 
            id_persona_allegado,
            id_persona,
            nombre_tutor || ' - ' || nombre_corto || ': ' || numero AS "Tutor",
            usuario,
            nivel_estudio_tutor,
            ocupacion_tutor,
            id_alumno,
            id_persona_alumno,
            legajo,
            NombreAlumno,
            tipo_allegado_nombre AS nombre,
            es_tutor AS tutor,
            activo,
            id_tipo_documento,
            numero,
            nombre_corto
        FROM AlumnoDocumentosPriorizados
        WHERE rn = 1;
        `,
        [id],
      );
      return objetoBuscado.rows;
    } catch (error) {
      // 🌟 INTERCEPTAMOS EL ERROR DE NODE: Creamos un error de texto plano estático
      // Esto evita que pg-pool intente leer el stack trace roto de la librería
      const mensajeSeguro =
        error && error.message
          ? error.message
          : "Error inesperado en consulta SQL";
      throw new Error(`[DB Error] ${mensajeSeguro}`);
    }
  }

  async getAllByApellidosDocumento(apellidodocumento) {
    const comodin = `${apellidodocumento}%`;

    try {
      //const objetoBuscado = (await pool.query(`select * from persona where activo <> 'B' and apellidos ILIKE $1`, [apellidosconcomodin]))

      const objetoBuscado = await pool.query(
        `  SELECT * FROM (
            SELECT DISTINCT ON (persona.id_persona) 
                persona.*, 
                persona_tipo_documento.id_tipo_documento, 
                persona_tipo_documento.numero, 
                td.nombre_corto,
                alumno.id_alumno,
                regular,
                motivo_desercion.nombre AS motivo_desercion -- <-- Se agrega el campo nombre asignándole un alias claro
            FROM persona 
            INNER JOIN persona_tipo_documento ON persona.id_persona = persona_tipo_documento.id_persona 
            INNER JOIN tipo_documento td ON td.id_tipo_documento = persona_tipo_documento.id_tipo_documento
            LEFT JOIN alumno ON alumno.id_persona = persona.id_persona
            LEFT JOIN motivo_desercion ON motivo_desercion.id_motivo_desercion = alumno.id_motivo_desercion -- <-- LEFT JOIN agregado
            WHERE persona.activo <> 'B' and (apellidos ILIKE $1 or numero ILIKE $1) --and es_alumno = 'N'
            ORDER BY 
                persona.id_persona, 
                CASE WHEN persona_tipo_documento.id_tipo_documento = 8 THEN 0 ELSE 1 END ASC, 
                persona_tipo_documento.fecha_alta ASC
        ) subconsulta 
        ORDER BY apellidos ASC, nombres ASC;  `,
        [comodin],
      );

      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

// ALTA / ACTUALIZACIÓN DE PERSONA ALLEGADA
  async createPersonaAllegada(objeto) {
    const fechaActual = format(new Date(), "yyyy-MM-dd HH:mm:ss");

    try {
      await pool.query("BEGIN");

      // Si no viene id_tipo_allegado, verificamos si la relación ya existe en la BD
      if (!objeto.id_tipo_allegado) {
        const existe = await pool.query(
          `SELECT * FROM persona_allegado WHERE id_persona = $1 AND id_alumno = $2`,
          [objeto.id_persona, objeto.id_alumno]
        );
        if (existe.rows.length > 0) {
          await pool.query("COMMIT");
          return existe.rows[0]; // Ya existe y no tiene datos nuevos para actualizar
        }
      }

      const query = `
        INSERT INTO persona_allegado (
            id_persona, id_alumno, id_tipo_allegado, id_estudio_alcanzado, 
            id_ocupacion, tutor, activo, 
            fecha_alta, usuario_alta, fecha_ultima_modificacion, usuario_ultima_modificacion
        ) 
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (id_persona, id_alumno) 
        DO UPDATE SET
            id_tipo_allegado = COALESCE(EXCLUDED.id_tipo_allegado, persona_allegado.id_tipo_allegado),
            id_estudio_alcanzado = COALESCE(EXCLUDED.id_estudio_alcanzado, persona_allegado.id_estudio_alcanzado),
            id_ocupacion = COALESCE(EXCLUDED.id_ocupacion, persona_allegado.id_ocupacion),
            tutor = COALESCE(EXCLUDED.tutor, persona_allegado.tutor),
            activo = COALESCE(EXCLUDED.activo, persona_allegado.activo),
            fecha_ultima_modificacion = EXCLUDED.fecha_ultima_modificacion,
            usuario_ultima_modificacion = EXCLUDED.usuario_ultima_modificacion
        RETURNING *;
      `;

      const valores = [
        objeto.id_persona,
        objeto.id_alumno,
        objeto.id_tipo_allegado || null,
        objeto.id_estudio_alcanzado || null,
        objeto.id_ocupacion || null,
        objeto.tutor,
        objeto.activo,
        fechaActual,
        objeto.usuario_sistema,
        fechaActual,
        objeto.usuario_sistema,
      ];

      const resultado = await pool.query(query, valores);
      await pool.query("COMMIT");
      return resultado.rows[0];
    } catch (error) {
      await pool.query("ROLLBACK");
      console.error("❌ Error al insertar/actualizar allegado en Postgres:", error);
      throw error;
    }
  }



  async eliminarAllegado(id) {
    try {
      await pool.query("BEGIN");
      const objetoBuscado = await pool.query(
        `delete from persona_allegado where id_persona_allegado=$1`,
        [id],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

  async ExistePersona(tipo, numero) {
    try {
      if (!tipo || !numero) {
        return "Faltan parámetros de búsqueda";
      }

      // Consulta en la tabla que relaciona personas con documentos
      const query = `
            SELECT id_persona 
            FROM persona_tipo_documento 
            WHERE id_tipo_documento = $1 AND numero = $2 
            LIMIT 1
            `;
      const result = await pool.query(query, [tipo, numero]);

      if (result.rows.length > 0) return true;
      else return false;
    } catch (error) {
      console.error("Error al validar documento:", error);
      return "Error interno del servidor";
    }
  }

  //ACTUALIZA DATOS DE UNA PERSONA ALLEGADA
  async updatePersonaAllegada(objeto, id) {
    try {
      await pool.query("BEGIN");
      const fechaActual = format(new Date(), "yyyy-MM-dd HH:mm:ss");
      const objetoBuscado = await pool.query(
        `update persona_allegado set id_persona = $2, id_alumno = $3, id_tipo_allegado = $4, id_estudio_alcanzado = $5, id_ocupacion = $6, tutor = $7, activo = $8, fecha_alta = $9, usuario_alta = $10, fecha_ultima_modificacion = $11, usuario_ultima_modificacion = $12 where id_persona_allegado=$1`,
        [
          id,
          objeto.id_persona,
          objeto.id_alumno,
          objeto.id_tipo_allegado,
          objeto.id_estudio_alcanzado,
          objeto.id_ocupacion,
          objeto.tutor,
          objeto.activo,
          fechaActual,
          objeto.usuario_sistema,
          fechaActual,
          objeto.usuario_sistema,
        ],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

  async getGrado(id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
              `SELECT
        g.jerarquia,
        g.id_grado,
        g.nombre,
        g.id_nivel,
        g.observaciones,
        g.id_grado_siguiente,
        g.nombre_corto,
        n.nombre AS nombre_nivel
      FROM grado g
      LEFT JOIN nivel n
        ON g.id_nivel = n.id_nivel
      AND n.id_establecimiento = g.id_establecimiento
      WHERE g.id_establecimiento = $1
      ORDER BY g.id_grado;`,
        [id_establecimiento],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getNivel(id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
        `select id_nivel, nombre, nombre_corto, observaciones, id_establecimiento from nivel where id_establecimiento = $1 order by id_nivel`,
        [id_establecimiento],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getDivision(id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
        `select id_division, division from divisiones where id_establecimiento = $1 order by id_division`,
        [id_establecimiento],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getAnioCursado(id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
        `select id_anio, anio, fecha_inicio, fecha_fin, estado from anio where id_establecimiento = $1 order by anio desc`,
        [id_establecimiento],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getListado(id, id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
        `select dc.*, g.*, a.*, d.* from alumno_datos_cursada dc, grado g, anio a, divisiones d, alumno alu
                where dc.id_grado = g.id_grado and dc.anio_cursada = a.id_anio and dc.id_division = d.id_division and
                alu.id_alumno = dc.id_alumno and alu.id_establecimiento = $2 and
                dc.id_alumno = $1
                order by a.anio DESC`,
        [id, id_establecimiento],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  // ALTA MÚLTIPLE
  async createAcademica(objeto) {
    const query = `
    INSERT INTO alumno_datos_cursada (
        id_alumno, id_grado, division, genero_costo_inscripcion, 
        pago_inscripcion, anio_cursada, id_division
    ) 
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING *;
    `;

    // Array para guardar los resultados de cada inserción
    const resultadosInsertados = [];

    try {
      await pool.query("BEGIN");

      // 🌟 RECORREMOS todo el historial académico que viene del frontend
      for (const item of objeto.historialAcademico) {
        const valores = [
          item.id_alumno,
          parseInt(item.id_grado),
          item.division,
          item.genero_cargo,
          item.pago_cargo,
          item.anio_cursada,
          parseInt(item.id_division),
        ];

        console.log("Intentando insertar registro con los valores:", valores);

        const resultado = await pool.query(query, valores);
        resultadosInsertados.push(resultado.rows[0]);
      }

      await pool.query("COMMIT");
      console.log(
        "Todos los registros se guardaron correctamente. Cantidad:",
        resultadosInsertados.length,
      );

      // Devolvemos el array con todos los registros creados o el primero si tu frontend espera solo un objeto
      return resultadosInsertados;
    } catch (error) {
      await pool.query("ROLLBACK");
      console.error(
        "❌ Error al insertar múltiples registros en Postgres:",
        error,
      );
      throw error;
    }
  }

  async deleteAcademica(id) {
    try {
      await pool.query("BEGIN");
      const objetoBuscado = await pool.query(
        `delete from alumno_datos_cursada where id_alumno_dato_cursada=$1`,
        [id],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

  async updateAcademica(objeto) {
    try {
      await pool.query("BEGIN");

      const resultados = [];

      // 1. Validamos que exista el historial y sea un array recorrible
      if (
        !objeto ||
        !objeto.historialAcademico ||
        !Array.isArray(objeto.historialAcademico)
      ) {
        return null;
      }

      // 2. Definimos el bucle para iterar sobre cada registro utilizando 'item'
      for (const item of objeto.historialAcademico) {
        // ¡Acá agregamos el UPDATE que faltaba al principio!
        const queryText = `
        UPDATE alumno_datos_cursada 
        SET id_alumno = $2, 
            id_grado = $3, 
            division = $4, 
            genero_costo_inscripcion = $5, 
            pago_inscripcion = $6, 
            anio_cursada = $7, 
            id_division = $8 
        WHERE id_alumno_dato_cursada = $1
        RETURNING *;
      `;

        const queryValues = [
          parseInt(item.id_alumno_dato_cursada), // $1
          parseInt(item.id_alumno), // $2
          parseInt(item.id_grado), // $3
          item.division, // $4
          item.genero_costo_inscripcion, // $5
          item.pago_inscripcion, // $6
          parseInt(item.anio_cursada), // $7
          parseInt(item.id_division), // $8
        ];

        // 3. Ejecutamos la consulta en tu pool de base de datos
        const resQuery = await pool.query(queryText, queryValues);
        // Nota: Si usás "this.pool" o "pool" directo, adaptalo según cómo esté instanciado en tu clase ContainerPg

        if (resQuery.rows.length > 0) {
          resultados.push(resQuery.rows[0]);
        }
      }
      await pool.query("COMMIT");
      return resultados;
    } catch (error) {
      console.error("Error en ContainerPg.updateAcademica:", error);
      await pool.query("ROLLBACK");
      throw error;
    }
  }

  async getMedios() {
    try {
      const objetoBuscado = await pool.query(
        `select * from medio_pago order by jerarquia`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getMarcas() {
    try {
      const objetoBuscado = await pool.query(
        `select id_marca_tarjeta, nombre from marca_tarjeta order by jerarquia`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getEntidades() {
    try {
      const objetoBuscado = await pool.query(
        `select id_entidad_bancaria, nombre from entidad_bancaria order by id_entidad_bancaria`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

    async getCargos() {
    try {
      const objetoBuscado = await pool.query(
        `select id_cargo_cuenta_corriente, nombre from cargo_cuenta_corriente order by nombre`,
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async getListadoPagos(id, id_establecimiento) {
    try {
      const objetoBuscado = await pool.query(
        `SELECT 
    at.id_alumno_tarjeta, 
    at.id_alumno, 
    at.id_medio_pago, 
    COALESCE(mp.nombre, '-') AS medio_pago, 
    at.id_marca_tarjeta, 
    COALESCE(mt.nombre, '-') AS marca_tarjeta, 
    at.id_entidad_bancaria, 
    COALESCE(eb.nombre, '-') AS entidad_bancaria, 
    COALESCE(at.numero_tarjeta, '-') AS numero_tarjeta, 
    COALESCE(at.nombre_titular, '-') AS nombre_titular, 
    COALESCE(at.activo, '-') AS activo
FROM alumno_tarjeta at
JOIN alumno a ON at.id_alumno = a.id_alumno
JOIN persona p ON a.id_persona = p.id_persona
JOIN medio_pago mp ON at.id_medio_pago = mp.id_medio_pago
LEFT JOIN marca_tarjeta mt ON at.id_marca_tarjeta = mt.id_marca_tarjeta
LEFT JOIN entidad_bancaria eb ON at.id_entidad_bancaria = eb.id_entidad_bancaria
WHERE a.id_alumno = $1
  AND a.id_establecimiento = $2;`,
        [id, id_establecimiento],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  // ALTA MÚLTIPLE
/*  async createPago(objeto) {
    const query = `
    INSERT INTO alumno_tarjeta (
        id_alumno, id_medio_pago, id_marca_tarjeta, id_entidad_bancaria, 
        numero_tarjeta, activo, nombre_titular
    ) 
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING *;
    `;

    try {
      await pool.query("BEGIN");

      if (
        Number(objeto.id_medio_pago) === 1 ||
        Number(objeto.id_medio_pago) === 2 ||
        Number(objeto.id_medio_pago) === 5 ||
        Number(objeto.id_medio_pago) === 6
      ) {
        objeto.id_marca_tarjeta = null;
        objeto.id_entidad_bancaria = null;
        objeto.numero_tarjeta = null;
        objeto.activo = null;
        objeto.nombre_titular = null;
      }

      const valores = [
        objeto.id_alumno,
        objeto.id_medio_pago,
        objeto.id_marca_tarjeta,
        objeto.id_entidad_bancaria,
        objeto.numero_tarjeta,
        objeto.activo,
        objeto.nombre_titular,
      ];

      console.log("Intentando insertar registro con los valores:", valores);

      const resultado = await pool.query(query, valores);

      await pool.query("COMMIT");

      return resultado;
    } catch (error) {
      await pool.query("ROLLBACK");
      console.error(
        "❌ Error al insertar múltiples registros en Postgres:",
        error,
      );
      throw error;
    }
  }*/

 
// ALTA / ACTUALIZACIÓN DE MEDIO DE PAGO
async createPago(objeto) {
  console.log("👉 Objeto recibido en createPago:", objeto);

  // Capturamos la PK ya sea que el frontend envíe id_alumno_tarjeta o la clave anterior
  const idTarjeta = 
    objeto.id_alumno_tarjeta || 
    objeto.id_persona_forma_pago || 
    objeto.id_persona_tarjeta || 
    objeto.id_tarjeta || 
    objeto.id;

  const insertQuery = `
    INSERT INTO alumno_tarjeta (
        id_alumno, id_medio_pago, id_marca_tarjeta, id_entidad_bancaria, 
        numero_tarjeta, activo, nombre_titular
    ) 
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING *;
  `;

  const updateQuery = `
    UPDATE alumno_tarjeta 
    SET 
        id_medio_pago = $1, 
        id_marca_tarjeta = $2, 
        id_entidad_bancaria = $3, 
        numero_tarjeta = $4, 
        activo = $5, 
        nombre_titular = $6
    WHERE id_alumno_tarjeta = $7
    RETURNING *;
  `;

  try {
    await pool.query("BEGIN");

    // Limpieza para medios de pago sin tarjeta (Efectivo, Transferencia, etc.)
    if (
      Number(objeto.id_medio_pago) === 1 ||
      Number(objeto.id_medio_pago) === 2 ||
      Number(objeto.id_medio_pago) === 5 ||
      Number(objeto.id_medio_pago) === 6
    ) {
      objeto.id_marca_tarjeta = null;
      objeto.id_entidad_bancaria = null;
      objeto.numero_tarjeta = null;
      objeto.activo = null;
      objeto.nombre_titular = null;
    }

    let resultado;

    if (idTarjeta) {
      // 🔄 UPDATE si existe la clave primaria
      const valoresUpdate = [
        objeto.id_medio_pago,
        objeto.id_marca_tarjeta,
        objeto.id_entidad_bancaria,
        objeto.numero_tarjeta,
        objeto.activo,
        objeto.nombre_titular,
        idTarjeta
      ];
      console.log("✅ Ejecutando UPDATE para id_alumno_tarjeta:", idTarjeta);
      resultado = await pool.query(updateQuery, valoresUpdate);
    } else {
      // ➕ INSERT si es un registro realmente nuevo
      const valoresInsert = [
        objeto.id_alumno,
        objeto.id_medio_pago,
        objeto.id_marca_tarjeta,
        objeto.id_entidad_bancaria,
        objeto.numero_tarjeta,
        objeto.activo,
        objeto.nombre_titular,
      ];
      console.log("➕ Ejecutando INSERT nuevo para id_alumno:", objeto.id_alumno);
      resultado = await pool.query(insertQuery, valoresInsert);
    }

    await pool.query("COMMIT");
    return resultado;

  } catch (error) {
    await pool.query("ROLLBACK");
    console.error("❌ Error al procesar pago en Postgres:", error);
    throw error;
  }
}


  async deletePago(id) {
    try {
      await pool.query("BEGIN");
      const objetoBuscado = await pool.query(
        `delete from alumno_tarjeta where id_alumno_tarjeta=$1`,
        [id],
      );
      await pool.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }

async generarArchivoDebito(idEstablecimiento = null) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const resultado = await client.query(
      `SELECT * FROM spcreacionarchivodebitobuffers($1)`,
      [idEstablecimiento ? parseInt(idEstablecimiento, 10) : null]
    );

    await client.query("COMMIT");

    const archivos = resultado.rows[0];

    return {
      archivo_visa_debito:
        archivos.archivo_visa_debito?.toString("utf8"),

      archivo_visa_credito:
        archivos.archivo_visa_credito?.toString("utf8"),

      archivo_mastercard_credito:
        archivos.archivo_mastercard_credito?.toString("utf8"),
    };

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}



  async updatePago(objeto) {
    try {
      pool.query("BEGIN");

      if (
        Number(objeto.id_medio_pago) === 1 ||
        Number(objeto.id_medio_pago) === 2 ||
        Number(objeto.id_medio_pago) === 5 ||
        Number(objeto.id_medio_pago) === 6
      ) {
        objeto.id_marca_tarjeta = null;
        objeto.id_entidad_bancaria = null;
        objeto.numero_tarjeta = null;
        objeto.activo = null;
        objeto.nombre_titular = null;
      }

      const queryText = `
        UPDATE alumno_tarjeta 
        SET id_alumno = $2, 
            id_medio_pago = $3, 
            id_marca_tarjeta = $4, 
            id_entidad_bancaria = $5, 
            numero_tarjeta = $6, 
            activo = $7, 
            nombre_titular = $8 
        WHERE id_alumno_tarjeta = $1
        RETURNING *;
      `;

      const queryValues = [
        objeto.id_alumno_tarjeta, // $1
        objeto.id_alumno, // $2
        objeto.id_medio_pago, // $3
        objeto.id_marca_tarjeta, // $4
        objeto.id_entidad_bancaria, // $5
        objeto.numero_tarjeta, // $6
        objeto.activo, // $7
        objeto.nombre_titular, // $8
      ];

      // 3. Ejecutamos la consulta en tu pool de base de datos
      const resultados = await pool.query(queryText, queryValues); 
    pool.query("COMMIT");
    return resultados;

  } catch (error) {
    console.error("Error en ContainerPg.updateAcademica:", error);
    pool.query("ROLLBACK");
    throw error;
  }
}


  async getEscuela(id) {
    try {
      const objetoBuscado = await pool.query(
        `select * from entidades_educativas where identidadeducativa=$1`,[id],
      );
      return objetoBuscado.rows[0];
    } catch (error) {
      throw error;
    }
  }

  async getEscuelas() {
  try {
    const objetoBuscado = await pool.query(
      `select * from entidades_educativas order by entidadeducativa`
    );
    return objetoBuscado.rows; // Devuelve la lista completa (Array)
  } catch (error) {
    throw error;
  }
}


    async parametros(id) {
    try {
      const objetoBuscado = await pool.query(
        `select * from parametros_sistema where id_establecimiento=$1`,[id],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async createPagoCuota(objeto) {
    const query = `
INSERT INTO transaccion_cuenta_corriente (
    id_alumno_cc,
    fecha_transaccion,
    id_estado_cuota,
    importe,
    fecha_pago,
    fecha_respuesta_prisma,
    usuario_ultima_modificacion,
    fecha_ultima_modificacion,
    numero_comprobante,
    numero_lote,
    numero_autorizacion,
    id_medio_pago,
    id_marca_tarjeta,
    id_motivo_rechazo1,
    id_motivo_rechazo2,
    codigo_error_debito,
    descripcion_error_debito,
    punto_venta,
    comprobante_tipo,
    comprobante_numero,
    importe_actualizado,
    fecha_actualizacion_importe,
    cae,
    notificado_rechazo,
    fecha_notificacion_rechazo,
    notificado_whatsapp,
    fecha_notificacion_whatsapp,
    notificado_mail,
    fecha_notificacion_mail
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 
    $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 
    $21, $22, $23, $24, $25, $26, $27, $28, $29
) 
RETURNING id_transaccion_cc;
    `;

    try {
      await pool.query("BEGIN");

      // $9: Comprobante Manual del Formulario
      const nroComprobanteManual = objeto.nroComprobante || objeto.numero_comprobante;

      // $20: Factura Electrónica de AFIP
      const nroFacturaAfip = objeto.comprobante_numero;

      const valoresBrutos = [
        objeto.id_alumno_cc,
        objeto.fecha_transaccion,
        objeto.id_estado_cuota,
        objeto.importe,
        objeto.fechaPago,
        objeto.fecha_respuesta_prisma,
        objeto.usuario,
        objeto.fecha_ultima_modificacion,
        nroComprobanteManual, // $9: numero_comprobante (Manual)
        objeto.nroLote,
        objeto.nroAutorizacion,
        objeto.id_medio_pago,
        objeto.id_marca_tarjeta,
        objeto.id_motivo_rechazo1,
        objeto.id_motivo_rechazo2,
        objeto.codigo_error_debito,
        objeto.descripcion_error_debito,
        objeto.punto_venta || objeto.puntoVenta,
        objeto.comprobante_tipo || objeto.tipoComprobante,   
        nroFacturaAfip,       // $20: comprobante_numero (AFIP)
        false,
        null,
        objeto.cae,
        false,
        null,
        false,
        null,
        false,
        null
      ];

      const valores = valoresBrutos.map((val) => (val === "" || val === undefined ? null : val));

      console.log("Intentando insertar registro con los valores:", valores);

      const resultado = await pool.query(query, valores);

      await pool.query("COMMIT");

      return resultado;
    } catch (error) {
      await pool.query("ROLLBACK");
      console.error("❌ Error al insertar múltiples registros en Postgres:", error);
      throw error;
    }
  }


async GenerarPagos(objeto) {
  const client = await pool.connect();

  let listaItems = [];
  if (Array.isArray(objeto)) {
    listaItems = objeto;
  } else if (objeto && typeof objeto === 'object') {
    if (Array.isArray(objeto.items)) listaItems = objeto.items;
    else if (Array.isArray(objeto.payload)) listaItems = objeto.payload;
    else if (Array.isArray(objeto.data)) listaItems = objeto.data;
  }

  const usuarioSistema = (objeto && typeof objeto === 'object' && !Array.isArray(objeto))
    ? (objeto.usuario_sistema || 'SISTEMA')
    : 'SISTEMA';

  const idEstablecimiento =
    (objeto && typeof objeto === 'object' && !Array.isArray(objeto)
      ? (objeto.id_establecimiento || objeto.identidadeducativa)
      : null)
    || (listaItems[0] ? (listaItems[0].id_establecimiento || listaItems[0].identidadeducativa) : null);

  const obtenerAlumnoQuery = `
    SELECT 
      p.apellidos, 
      p.nombres, 
      COALESCE(td.nombre_corto, 'DNI') AS tipo_documento, 
      ptd.numero AS numero_documento
    FROM alumno a
    INNER JOIN persona p ON p.id_persona = a.id_persona
    LEFT JOIN persona_tipo_documento ptd ON ptd.id_persona = p.id_persona
    LEFT JOIN tipo_documento td ON td.id_tipo_documento = ptd.id_tipo_documento
    WHERE a.id_alumno = $1
    LIMIT 1;
  `;

  const obtenerAnioCursado = `
    SELECT adc.anio_cursada 
    FROM alumno_datos_cursada adc
    LEFT JOIN anio a ON a.id_anio = $2
    WHERE adc.id_alumno = $1
      AND (
        adc.anio_cursada::text = $2::text
        OR (a.anio IS NOT NULL AND adc.anio_cursada::text = a.anio::text)
      )
    LIMIT 1;
  `;

  const query1 = `
    INSERT INTO alumno_cuenta_corriente (
        id_alumno, usuario_alta, fecha_generacion_cc, cuota, 
        descripcion, id_cargo_cuenta_corriente, importe, numero_cuota
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id_alumno_cc;
  `;

  const query2 = `
    INSERT INTO transaccion_cuenta_corriente (
        id_alumno_cc, fecha_transaccion, id_estado_cuota, importe, fecha_pago,
        fecha_respuesta_prisma, usuario_ultima_modificacion, fecha_ultima_modificacion,
        numero_comprobante, numero_lote, numero_autorizacion, id_medio_pago,
        id_marca_tarjeta, id_motivo_rechazo1, id_motivo_rechazo2, codigo_error_debito,
        descripcion_error_debito, punto_venta, comprobante_tipo, comprobante_numero,
        importe_actualizado, fecha_actualizacion_importe, cae,
        notificado_rechazo, fecha_notificacion_rechazo, notificado_whatsapp, 
        fecha_notificacion_whatsapp, notificado_mail, fecha_notificacion_mail
    ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
        $21, $22, $23, $24, $25, $26, $27, $28, $29
    )
    RETURNING *;
  `;

  let generados = 0;
  let noGenerados = 0;
  const detallesGenerados = [];
  const detallesNoGenerados = [];

  try {
    await client.query("BEGIN");

    // 1. Parámetros del sistema priorizando el establecimiento
    const paramsMap = {};
    try {
      let sqlParams = `
        SELECT parametro, valor, id_establecimiento
        FROM parametros_sistema 
        WHERE parametro IN (
          'valida_cuotas_impagas_pago_inscripcion',
          'importe_inscripcion_inicial',
          'importe_inscripcion_primario',
          'importe_cuota_uno_nivel_inicial',
          'importe_cuota_dos_nivel_inicial',
          'importe_cuota_tres_nivel_inicial',
          'importe_cuota_uno_nivel_primario',
          'importe_cuota_dos_nivel_primario',
          'importe_cuota_tres_nivel_primario',
          'envia_notif_al_generar_cargo',
          'envia_detalle_deuda_en_correo',
          'envia_forma_pago_en_correo'
        )
      `;
      const queryValues = [];
      if (idEstablecimiento) {
        sqlParams += ` AND (id_establecimiento = $1 OR id_establecimiento IS NULL) 
                       ORDER BY CASE WHEN id_establecimiento = $1 THEN 0 ELSE 1 END ASC`;
        queryValues.push(idEstablecimiento);
      }

      const resParams = await client.query(sqlParams, queryValues);
      resParams.rows.forEach((r) => {
        if (paramsMap[r.parametro] === undefined) {
          paramsMap[r.parametro] = String(r.valor).trim();
        }
      });
    } catch (eParams) {
      console.error("Error al leer parametros_sistema:", eParams);
    }

    // 2. Resolver niveles del establecimiento
    let idNivelInicial = null;
    let idNivelPrimario = null;
    try {
      const sqlNiveles = idEstablecimiento
        ? `SELECT id_nivel, nombre, nombre_corto
           FROM public.nivel
           WHERE id_establecimiento = $1
           ORDER BY id_nivel ASC`
        : `SELECT id_nivel, nombre, nombre_corto
           FROM public.nivel
           ORDER BY id_nivel ASC`;

      const resNiveles = await client.query(sqlNiveles, idEstablecimiento ? [idEstablecimiento] : []);
      for (const n of resNiveles.rows) {
        const idN = Number(n.id_nivel);
        const desc = `${n.nombre || ''} ${n.nombre_corto || ''}`.toLowerCase().trim();
        if (
          idNivelInicial === null &&
          (desc.includes('inicial') || desc.includes('jardin') || desc.includes('jardín') || desc.includes('maternal') || desc.includes('sala') || desc === 'ni' || desc === 'ei')
        ) {
          idNivelInicial = idN;
        }
        if (
          idNivelPrimario === null &&
          (desc.includes('primario') || desc.includes('primaria') || desc === 'np' || desc === 'ep')
        ) {
          idNivelPrimario = idN;
        }
      }
    } catch (eNiveles) {
      console.error("Error al consultar nivel:", eNiveles);
    }

    const nivelInicialObjetivo = idNivelInicial;
    const nivelPrimarioObjetivo = idNivelPrimario;

    console.log('GenerarPagos debug:', {
      idEstablecimiento,
      nivelInicialObjetivo,
      nivelPrimarioObjetivo,
      primerItem: listaItems[0]
    });

    // 3. Resolver cargos desde cargo_cuenta_corriente (tabla global sin id_establecimiento)
    let idCargoInscripcion = null;
    let idCargoMateriales = null;
    try {
      const resCargos = await client.query(`
        SELECT id_cargo_cuenta_corriente, nombre, nombre_corto, observaciones
        FROM public.cargo_cuenta_corriente
        ORDER BY id_cargo_cuenta_corriente ASC
      `);
      for (const c of resCargos.rows) {
        const idC = Number(c.id_cargo_cuenta_corriente);
        const texto = `${c.nombre || ''} ${c.nombre_corto || ''} ${c.observaciones || ''}`.toLowerCase();
        if (idCargoInscripcion === null && texto.includes('inscripci')) {
          idCargoInscripcion = idC;
        }
        if (idCargoMateriales === null && texto.includes('material')) {
          idCargoMateriales = idC;
        }
      }
    } catch (eCargos) {
      console.error("Error al consultar cargo_cuenta_corriente:", eCargos);
    }

    if (idCargoInscripcion === null) idCargoInscripcion = 1;
    if (idCargoMateriales === null) idCargoMateriales = 3;

    const checkDeudaQuery = `
      SELECT 1 
      FROM transaccion_cuenta_corriente tcc
      INNER JOIN alumno_cuenta_corriente acc ON acc.id_alumno_cc = tcc.id_alumno_cc
      WHERE acc.id_alumno = $1
        AND acc.id_cargo_cuenta_corriente <> $2::int
      GROUP BY acc.id_alumno
      HAVING SUM(tcc.importe) > 0
      LIMIT 1;
    `;

    const valorRawDeuda = paramsMap['valida_cuotas_impagas_pago_inscripcion'] || 'N';
    const validaParametroDeuda = ['S', 'SI', 'TRUE', '1'].includes(String(valorRawDeuda).toUpperCase());
    const alumnosInscritosEnEsteProceso = new Set();

    for (const item of listaItems) {
      const idEstItem = item.id_establecimiento || item.identidadeducativa || idEstablecimiento || null;
      const idCargo = Number(item.id_cargo_cuenta_corriente);
      const descCargo = String(item.descripcion || '').toLowerCase();
      const esInscripcion = idCargo === idCargoInscripcion || descCargo.includes('inscripci');
      const esMateriales = idCargo === idCargoMateriales || descCargo.includes('material');

      const resDatosAlumno = await client.query(obtenerAlumnoQuery, [item.id_alumno]);
      const infoAlumno = resDatosAlumno.rows[0] || {
        apellidos: 'Alumno',
        nombres: `ID ${item.id_alumno}`,
        tipo_documento: 'DNI',
        numero_documento: ''
      };

      // Resolver nivel efectivo sin mezclar IDs de otro establecimiento
      let idNivelEfectivo = null;

      // 1. Si el texto del nivel indica explícitamente Nivel Inicial y existe nivelInicialObjetivo
      const textoNivelItem = `${item.nivel || ''} ${item.nombre_nivel || ''}`.toLowerCase().trim();
      if (
        nivelInicialObjetivo &&
        (textoNivelItem.includes('inicial') || textoNivelItem.includes('jardin') || textoNivelItem.includes('jardín') || textoNivelItem.includes('maternal'))
      ) {
        idNivelEfectivo = nivelInicialObjetivo;
      }

      // 2. Si viene id_grado, consultamos su id_nivel en public.grado
      if (!idNivelEfectivo && item.id_grado) {
        const resGradoItem = await client.query(
          `SELECT g.id_nivel
           FROM public.grado g
           WHERE g.id_grado = $1
             AND ($2::int IS NULL OR g.id_establecimiento = $2::int)
           LIMIT 1`,
          [Number(item.id_grado), idEstItem ? Number(idEstItem) : null]
        );
        if (resGradoItem.rows[0]?.id_nivel) {
          idNivelEfectivo = Number(resGradoItem.rows[0].id_nivel);
        }
      }

      // 3. Si no, buscamos en alumno_datos_cursada priorizando el año del ítem y el establecimiento
      if (!idNivelEfectivo) {
        const resCursadaNivel = await client.query(
          `SELECT g.id_nivel
           FROM public.alumno_datos_cursada adc
           INNER JOIN public.grado g ON g.id_grado = adc.id_grado
           INNER JOIN public.alumno a ON a.id_alumno = adc.id_alumno
           LEFT JOIN public.anio an ON an.id_anio = $2
           WHERE adc.id_alumno = $1
             AND ($3::int IS NULL OR a.id_establecimiento = $3::int)
             AND ($3::int IS NULL OR g.id_establecimiento = $3::int)
           ORDER BY
             CASE
               WHEN $2 IS NOT NULL AND (
                 adc.anio_cursada::text = $2::text
                 OR (an.anio IS NOT NULL AND adc.anio_cursada::text = an.anio::text)
               ) THEN 0
               ELSE 1
             END ASC,
             adc.id_alumno_dato_cursada DESC
           LIMIT 1`,
          [
            Number(item.id_alumno),
            item.id_anio ?? null,
            idEstItem ? Number(idEstItem) : null
          ]
        );
        if (resCursadaNivel.rows[0]?.id_nivel) {
          idNivelEfectivo = Number(resCursadaNivel.rows[0].id_nivel);
        }
      }

      // 4. Último recurso: item.id_nivel solo si pertenece al establecimiento
      if (!idNivelEfectivo && item.id_nivel) {
        const resNivelEst = await client.query(
          `SELECT id_nivel
           FROM public.nivel
           WHERE id_nivel = $1
             AND ($2::int IS NULL OR id_establecimiento = $2::int)
           LIMIT 1`,
          [Number(item.id_nivel), idEstItem ? Number(idEstItem) : null]
        );
        if (resNivelEst.rows[0]?.id_nivel) {
          idNivelEfectivo = Number(resNivelEst.rows[0].id_nivel);
        }
      }

      console.log('DEBUG NIVEL MATERIALES:', {
        id_alumno: item.id_alumno,
        idEstItem,
        item_id_grado: item.id_grado,
        item_id_nivel: item.id_nivel,
        item_nivel: item.nivel,
        item_grado: item.grado,
        idNivelEfectivo,
        nivelInicialObjetivo
      });

      // Materiales solo aplica a Nivel Inicial del establecimiento
      if (esMateriales) {
        if (!nivelInicialObjetivo) {
          noGenerados++;
          detallesNoGenerados.push({
            ...infoAlumno,
            motivo: 'No se encontró un Nivel Inicial configurado para el establecimiento'
          });
          continue;
        }

        if (idNivelEfectivo !== nivelInicialObjetivo) {
          noGenerados++;
          detallesNoGenerados.push({
            ...infoAlumno,
            motivo: 'El cargo de Materiales solo aplica a Nivel Inicial'
          });
          continue;
        }
      }

      // Validación de duplicidad
      if (esInscripcion) {
        if (!alumnosInscritosEnEsteProceso.has(item.id_alumno)) {
          const inscripcionPrevia = await client.query(
            `SELECT 1 FROM alumno_cuenta_corriente 
             WHERE id_alumno = $1 
               AND id_cargo_cuenta_corriente = $2 
               AND cuota = $3 
             LIMIT 1;`,
            [item.id_alumno, idCargo, item.cuota]
          );

          if (inscripcionPrevia.rows.length > 0) {
            noGenerados++;
            detallesNoGenerados.push({
              ...infoAlumno,
              motivo: `Ya posee un cargo de Inscripción generado para el año ${item.cuota}`
            });
            continue;
          }

          alumnosInscritosEnEsteProceso.add(item.id_alumno);
        } else {
          const existeExacto = await client.query(
            `SELECT 1 FROM alumno_cuenta_corriente 
             WHERE id_alumno = $1 
               AND id_cargo_cuenta_corriente = $2 
               AND descripcion = $3 
             LIMIT 1;`,
            [item.id_alumno, idCargo, item.descripcion]
          );

          if (existeExacto.rows.length > 0) {
            noGenerados++;
            detallesNoGenerados.push({
              ...infoAlumno,
              motivo: 'Ya tiene el cargo o cuota generada'
            });
            continue;
          }
        }
      } else {
        const existeCargo = await client.query(
          `SELECT 1 FROM alumno_cuenta_corriente 
           WHERE id_alumno = $1 
             AND id_cargo_cuenta_corriente = $2 
             AND (
               ($5::boolean AND descripcion = $4) 
               OR (NOT $5::boolean AND cuota = $3)
             ) 
           LIMIT 1;`,
          [item.id_alumno, idCargo, item.cuota || null, item.descripcion || null, esMateriales]
        );

        if (existeCargo.rows.length > 0) {
          noGenerados++;
          detallesNoGenerados.push({
            ...infoAlumno,
            motivo: 'Ya tiene el cargo o cuota generada'
          });
          continue;
        }
      }

      // Lógica de inscripción y proyección de grado
      if (esInscripcion) {
        let registrosCursada = [];
        try {
          const resCursadas = await client.query(`
            SELECT id_grado, anio_cursada
            FROM alumno_datos_cursada
            WHERE id_alumno = $1
            ORDER BY id_alumno_dato_cursada DESC
          `, [item.id_alumno]);
          registrosCursada = resCursadas.rows || [];
        } catch (eCursada) {
          console.error("Error al consultar alumno_datos_cursada:", eCursada);
        }

        let anioObjetivoStr = item.anio ? String(item.anio).trim() : '';
        if (!anioObjetivoStr && item.id_anio) {
          try {
            const resAnio = await client.query(
              `SELECT anio FROM anio WHERE id_anio = $1 LIMIT 1`,
              [item.id_anio]
            );
            if (resAnio.rows[0]?.anio !== undefined && resAnio.rows[0]?.anio !== null) {
              anioObjetivoStr = String(resAnio.rows[0].anio).trim();
            }
          } catch (eAnio) {
            // Fallback
          }
        }

        const esRegistroDelAnioObjetivo = (reg) => {
          const valCursada = reg?.anio_cursada !== undefined && reg?.anio_cursada !== null
            ? String(reg.anio_cursada).trim()
            : '';
          if (!valCursada) return false;
          const coincideIdAnio = item.id_anio && valCursada === String(item.id_anio).trim();
          const coincideAnioNum = anioObjetivoStr && valCursada === anioObjetivoStr;
          return Boolean(coincideIdAnio || coincideAnioNum);
        };

        const cursadaAnioObjetivo = registrosCursada.find(esRegistroDelAnioObjetivo);
        const tieneRegistrosOtrosAnios = registrosCursada.some((r) => !esRegistroDelAnioObjetivo(r));

        let idNivelCorrespondiente = null;

        if (cursadaAnioObjetivo) {
          const idGradoObjetivo = cursadaAnioObjetivo.id_grado || item.id_grado || null;
          if (idGradoObjetivo) {
            const resGradoObj = await client.query(`
              SELECT id_nivel
              FROM grado
              WHERE id_grado = $1
              LIMIT 1
            `, [idGradoObjetivo]);

            if (resGradoObj.rows.length > 0 && resGradoObj.rows[0].id_nivel) {
              idNivelCorrespondiente = Number(resGradoObj.rows[0].id_nivel);
            }
          }
        } else if (!tieneRegistrosOtrosAnios) {
          noGenerados++;
          detallesNoGenerados.push({
            ...infoAlumno,
            motivo: `No se generó el cargo porque al ingresante le falta el registro de cursada para el año ${anioObjetivoStr || item.anio || item.id_anio}`
          });
          continue;
        } else {
          const idGradoActual = (registrosCursada[0] && registrosCursada[0].id_grado) || item.id_grado || null;
          let idGradoSiguiente = null;

          if (idGradoActual) {
            const resGrado = await client.query(`
              SELECT id_grado_siguiente, id_nivel 
              FROM grado 
              WHERE id_grado = $1 
              LIMIT 1
            `, [idGradoActual]);

            if (resGrado.rows.length > 0) {
              idGradoSiguiente = resGrado.rows[0].id_grado_siguiente;
              if (idGradoSiguiente && Number(idGradoSiguiente) > 0) {
                const resGradoSig = await client.query(`
                  SELECT id_nivel 
                  FROM grado 
                  WHERE id_grado = $1 
                  LIMIT 1
                `, [idGradoSiguiente]);

                if (resGradoSig.rows.length > 0) {
                  idNivelCorrespondiente = Number(resGradoSig.rows[0].id_nivel);
                }
              }
            }
          }

          if (!idGradoSiguiente || Number(idGradoSiguiente) === 0) {
            noGenerados++;
            detallesNoGenerados.push({
              ...infoAlumno,
              motivo: 'El alumno no se le generó inscripción porque ya es egresado este año'
            });
            continue;
          }
        }

        if (idNivelCorrespondiente === nivelPrimarioObjetivo) {
          if (descCargo.includes('1/2') || descCargo.includes('1/3')) {
            item.importe = Number(paramsMap['importe_cuota_uno_nivel_primario'] || item.importe);
          } else if (descCargo.includes('2/2') || descCargo.includes('2/3')) {
            item.importe = Number(paramsMap['importe_cuota_dos_nivel_primario'] || item.importe);
          } else if (descCargo.includes('3/3')) {
            item.importe = Number(paramsMap['importe_cuota_tres_nivel_primario'] || item.importe);
          } else {
            item.importe = Number(paramsMap['importe_inscripcion_primario'] || item.importe);
          }
        } else if (idNivelCorrespondiente === nivelInicialObjetivo) {
          if (descCargo.includes('1/2') || descCargo.includes('1/3')) {
            item.importe = Number(paramsMap['importe_cuota_uno_nivel_inicial'] || item.importe);
          } else if (descCargo.includes('2/2') || descCargo.includes('2/3')) {
            item.importe = Number(paramsMap['importe_cuota_dos_nivel_inicial'] || item.importe);
          } else if (descCargo.includes('3/3')) {
            item.importe = Number(paramsMap['importe_cuota_tres_nivel_inicial'] || item.importe);
          } else {
            item.importe = Number(paramsMap['importe_inscripcion_inicial'] || item.importe);
          }
        }

        if (validaParametroDeuda) {
          const tieneDeuda = await client.query(checkDeudaQuery, [item.id_alumno, idCargoInscripcion]);
          if (tieneDeuda.rows.length > 0) {
            noGenerados++;
            detallesNoGenerados.push({
              ...infoAlumno,
              motivo: 'Posee cuotas impagas'
            });
            continue;
          }
        }
      } else {
        const existeAnio = await client.query(obtenerAnioCursado, [item.id_alumno, item.id_anio]);
        if (existeAnio.rowCount === 0) {
          noGenerados++;
          detallesNoGenerados.push({
            ...infoAlumno,
            motivo: `Al alumno le falta generar en Gestión Académica datos del cursado correspondiente al año académico ${item.anio}`
          });
          continue;
        }
      }

      const cuotaValor =
        item.cuota ||
        item.numero_cuota ||
        item.nro_cuota ||
        (item.anio ? `${item.numero_cuota || 1}/${item.anio}` : '1');

      const valores1 = [
        item.id_alumno,
        usuarioSistema,
        item.fecha,
        String(cuotaValor),
        item.descripcion,
        item.id_cargo_cuenta_corriente,
        item.importe || 0,
        item.numero_cuota || null
      ];
      const res1 = await client.query(query1, valores1);
      const idAlumnoCc = res1.rows[0].id_alumno_cc;

      const valores2 = [
        idAlumnoCc, item.fecha, 1, item.importe || 0, null, null,
        usuarioSistema, item.fecha, null, null, null, null, null,
        null, null, null, null, null, null, null, false, null, null,
        false, null, false, null, false, null
      ];

      const res2 = await client.query(query2, valores2);
      const filaTransaccion = res2.rows[0];
      // Revisa el nombre exacto de la PK en tu tabla (ej. id_transaccion_cc o id_transaccion)
      const idTransaccionCc = filaTransaccion?.id_transaccion_cc ?? filaTransaccion?.id;

      detallesGenerados.push({
        id_alumno: item.id_alumno,
        id_alumno_cc: idAlumnoCc,
        id_transaccion_cc: idTransaccionCc,
        ...infoAlumno,
        descripcion: item.descripcion
      });

      generados++;
    }

    await client.query("COMMIT");

    // Envío de correo posterior al COMMIT
    const esParametroHabilitado = (nombreParametro, defaultValue = false) => {
      const raw = paramsMap[nombreParametro];
      if (raw === undefined || raw === null || String(raw).trim() === '') {
        return defaultValue;
      }
      return ['S', 'SI', 'TRUE', '1'].includes(String(raw).trim().toUpperCase());
    };

    const enviaNotifAlGenerarCargo = esParametroHabilitado('envia_notif_al_generar_cargo', false);
    const enviaDetalleDeudaEnCorreo = esParametroHabilitado('envia_detalle_deuda_en_correo', false);
    const enviaFormaPagoEnCorreo = esParametroHabilitado('envia_forma_pago_en_correo', false);

    const esEmailValido = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());

    async function obtenerCorreosAlumnoYAllegados(dbClient, idAlumno) {
      const sql = `
        SELECT DISTINCT LOWER(TRIM(p.correo_electronico)) AS correo
        FROM public.alumno a
        LEFT JOIN public.persona_allegado pa
          ON pa.id_alumno = a.id_alumno
         AND UPPER(TRIM(COALESCE(pa.activo::text, 'S'))) = 'S'
        INNER JOIN public.persona p
          ON p.id_persona = a.id_persona
          OR p.id_persona = pa.id_persona
        WHERE a.id_alumno = $1
          AND UPPER(TRIM(COALESCE(p.activo::text, 'S'))) = 'S'
          AND UPPER(TRIM(COALESCE(p.recibe_notif_x_correo::text, ''))) = 'S'
          AND p.correo_electronico IS NOT NULL
          AND TRIM(p.correo_electronico) <> ''
      `;
      const { rows } = await dbClient.query(sql, [Number(idAlumno)]);
      return rows
        .map((r) => String(r.correo || '').trim().toLowerCase())
        .filter((mail) => esEmailValido(mail));
    }

    const construirLogoHtml = (logoRaw, nombreEscuela) => {
      if (!logoRaw) return '';
      const limpio = String(logoRaw).trim();
      if (!limpio) return '';

      let srcLogo = limpio;
      if (!limpio.startsWith('http://') && !limpio.startsWith('https://') && !limpio.startsWith('data:image/')) {
        const sinEspacios = limpio.replace(/\s+/g, '');
        const esBase64 = /^[A-Za-z0-9+/=]+$/.test(sinEspacios) && sinEspacios.length > 100;
        if (esBase64) {
          srcLogo = `data:image/png;base64,${sinEspacios}`;
        } else {
          const baseApi = String(process.env.REACT_APP_API_URL || process.env.API_URL || '').replace(/\/+$/, '');
          const rutaRelativa = limpio.startsWith('/') ? limpio : `/${limpio}`;
          srcLogo = baseApi ? `${baseApi}${rutaRelativa}` : rutaRelativa;
        }
      }

      return `
        <img
          src="${srcLogo}"
          alt="Logo ${nombreEscuela || 'Institución'}"
          style="max-height: 54px; max-width: 140px; object-fit: contain; display: block; border-radius: 6px; background: #ffffff; padding: 4px;"
        />
      `;
    };

    if (enviaNotifAlGenerarCargo && generados > 0) {
      let nombreEscuela = 'Institución Educativa';
      let logoEscuelaHtml = '';
      if (idEstablecimiento) {
        try {
          const resEscuela = await pool.query(
            `SELECT entidadeducativa, logo FROM public.entidades_educativas WHERE identidadeducativa = $1 LIMIT 1`,
            [Number(idEstablecimiento)]
          );
          if (resEscuela.rows[0]) {
            nombreEscuela = resEscuela.rows[0].entidadeducativa || nombreEscuela;
            logoEscuelaHtml = construirLogoHtml(resEscuela.rows[0].logo, nombreEscuela);
          }
        } catch (errEscuela) {
          console.error('Error al consultar datos de la escuela para el correo:', errEscuela);
        }
      }

      const porCorreo = new Map(); // correo -> array de cargos generados para ese destinatario

      for (const itemGen of detallesGenerados) {
        if (!itemGen.id_alumno) continue;
        const correos = await obtenerCorreosAlumnoYAllegados(pool, itemGen.id_alumno);
        for (const correo of correos) {
          if (!porCorreo.has(correo)) porCorreo.set(correo, []);
          porCorreo.get(correo).push(itemGen);
        }
      }

      let formasPagoHtml = '';
      if (enviaFormaPagoEnCorreo) {
        try {
          const sqlMedios = `
            SELECT *
            FROM medio_pago
            WHERE UPPER(TRIM(COALESCE(se_muestra_alta_manual::text, ''))) = 'S'
            ORDER BY 1 ASC;
          `;
          const resMedios = await pool.query(sqlMedios);
          const mediosHabilitados = resMedios.rows || [];

          if (mediosHabilitados.length > 0) {
            const itemsMedios = mediosHabilitados
              .map((m) => {
                const nombreMedio = m.nombre || m.descripcion || m.medio_pago || 'Medio de pago';
                const detalleExtra = m.cbu || m.alias || m.detalle || m.observaciones || '';
                return detalleExtra
                  ? `<li style="margin-bottom: 6px; color: #1e293b;"><strong style="color: #1e3a8a;">${nombreMedio}:</strong> ${detalleExtra}</li>`
                  : `<li style="margin-bottom: 6px; color: #1e293b;"><strong style="color: #1e3a8a;">${nombreMedio}</strong></li>`;
              })
              .join('');

            formasPagoHtml = `
              <div style="margin-top: 18px; background: #f8fafc; border: 1px solid #cbd5e1; border-left: 4px solid #2563eb; border-radius: 8px; padding: 14px 16px;">
                <h3 style="margin: 0 0 8px 0; font-size: 15px; color: #1e3a8a;">Formas de pago habilitadas</h3>
                <ul style="margin: 0; padding-left: 18px; font-size: 13px;">${itemsMedios}</ul>
              </div>
            `;
          }
        } catch (errMedios) {
          console.error('Error al consultar formas de pago para el correo:', errMedios);
        }
      }

      const sqlDeudaAlumno = `
        SELECT 
            x.anio,
            x.mes,
            x.cuota,
            x.descripcion_cuota,
            x.importe,
            x.importe_pagado,
            x.saldo_periodo AS importe_adeudado,
            x.estado
        FROM public.fn_obtener_listado(
            'SALDO_POR_ANIO_MES',
            jsonb_build_object(
                'alumno_id', $1::int,
                'solo_deudores', true
            )
        ) AS f(data)
        CROSS JOIN LATERAL jsonb_to_record(f.data) AS x(
            anio INT,
            mes INT,
            alumno_id INT,
            legajo TEXT,
            alumno_nombre TEXT,
            documento TEXT,
            grado TEXT,
            id_alumno_cc INT,
            cuota TEXT,
            descripcion_cuota TEXT,
            importe NUMERIC,
            importe_pagado NUMERIC,
            saldo_periodo NUMERIC,
            estado TEXT
        )
        WHERE x.importe_pagado = 0
        ORDER BY x.anio, x.mes;
      `;

      for (const [correoDestino, cargosAlumno] of porCorreo.entries()) {
        if (!correoDestino || !cargosAlumno || cargosAlumno.length === 0) continue;

        const itemsCargosHtml = cargosAlumno
          .map(
            (d) => `
              <li style="margin-bottom: 6px; color: #1f2937;">
                <strong>${d.apellidos}, ${d.nombres}</strong>
                <span style="color: #4b5563;">(${d.tipo_documento || 'DNI'}: ${d.numero_documento || '-'})</span>
                — <span style="color: #0f766e; font-weight: 600;">${d.descripcion}</span>
              </li>
            `
          )
          .join('');

        let seccionDeudaHtml = '';
        if (enviaDetalleDeudaEnCorreo) {
          const alumnosUnicos = [];
          const vistos = new Set();
          for (const d of cargosAlumno) {
            if (d.id_alumno && !vistos.has(d.id_alumno)) {
              vistos.add(d.id_alumno);
              alumnosUnicos.push(d);
            }
          }

          let detalleHtml = '';
          for (const alum of alumnosUnicos) {
            const resDeuda = await pool.query(sqlDeudaAlumno, [Number(alum.id_alumno)]);
            const cuotasDebe = resDeuda.rows || [];

            if (cuotasDebe.length === 0) {
              detalleHtml += `
                <div style="margin-bottom: 12px; padding: 10px 12px; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px;">
                  <div style="font-weight: 600; color: #166534;">
                    ${alum.apellidos}, ${alum.nombres} <span style="font-weight: 400;">(${alum.tipo_documento || 'DNI'}: ${alum.numero_documento || '-'})</span>
                  </div>
                  <p style="margin: 4px 0 0 0; font-size: 13px; color: #15803d;">Sin cuotas impagas registradas.</p>
                </div>
              `;
            } else {
              const itemsCuotas = cuotasDebe
                .map((c) => {
                  const concepto = c.descripcion_cuota || c.cuota || `Mes ${c.mes}/${c.anio}`;
                  const saldo = Number(c.importe_adeudado ?? c.importe ?? 0).toFixed(2);
                  const cuotaLimpia = String(c.cuota ?? '').trim();
                  const descLimpia = String(c.descripcion_cuota ?? c.descripcion ?? '').trim();
                  const codigoCuota = cuotaLimpia
                    ? cuotaLimpia
                    : (descLimpia ? descLimpia.slice(0, 3).toUpperCase() : '-');

                  return `
                    <li style="margin-bottom: 5px; color: #7f1d1d;">
                      <span>${concepto}</span>
                      <span style="color: #991b1b;">(${codigoCuota})</span> —
                      <strong style="color: #b91c1c;">Adeuda: $${saldo}</strong>
                      <span style="font-size: 12px; color: #9a3412;">(${c.estado || 'Impaga'})</span>
                    </li>
                  `;
                })
                .join('');

              detalleHtml += `
                <div style="margin-bottom: 12px; padding: 10px 12px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px;">
                  <div style="font-weight: 600; color: #991b1b; margin-bottom: 4px;">
                    ${alum.apellidos}, ${alum.nombres} <span style="font-weight: 400; color: #7f1d1d;">(${alum.tipo_documento || 'DNI'}: ${alum.numero_documento || '-'})</span>
                  </div>
                  <ul style="margin: 4px 0 0 0; padding-left: 18px; font-size: 13px;">${itemsCuotas}</ul>
                </div>
              `;
            }
          }

          seccionDeudaHtml = `
            <div style="margin-top: 18px; background: #fffbeb; border: 1px solid #fde68a; border-left: 4px solid #d97706; border-radius: 8px; padding: 14px 16px;">
              <h3 style="margin: 0 0 10px 0; font-size: 15px; color: #92400e;">Detalle de cuotas adeudadas</h3>
              ${detalleHtml}
            </div>
          `;
        }

          const SeccionPaginaHtml = `
            <div style="margin-top: 18px; background: #fffbeb; border: 1px solid #fde68a; border-left: 4px solid #d97706; border-radius: 8px; padding: 14px 16px;">
              <h3 style="margin: 0 0 10px 0; font-size: 15px; color: #0e2d92;">Acceso al Sistema</h3>
              <h5 style="margin: 0 0 10px 0; font-size: 15px; color: #0e2d92;">https://gestion.escuelasagradafamilia.com.ar</h5>
              <h5 style="margin: 0 0 10px 0; font-size: 15px; color: #0e2d92;">Usuario: DNI</h5>
              <h5 style="margin: 0 0 10px 0; font-size: 15px; color: #0e2d92;">Clave: DNI</h5>
              <h5 style="margin: 0 0 10px 0; font-size: 15px; color: #0e2d92;">NOTA: Una vez que ingrese al Sistema, debe cambiar su clave</h5>
            </div>
          `;

        const encabezadoHtml = `
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #1e3a8a; color: #ffffff;">
            <tr>
              ${logoEscuelaHtml ? `<td style="padding: 16px 12px 16px 20px; vertical-align: middle; width: 90px;">${logoEscuelaHtml}</td>` : ''}
              <td style="padding: 16px 20px 16px ${logoEscuelaHtml ? '6px' : '20px'}; vertical-align: middle;">
                <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; color: #bfdbfe;">${nombreEscuela}</div>
                <h1 style="margin: 2px 0 0 0; font-size: 20px; font-weight: 700; color: #ffffff;">Aviso de generación de cargos</h1>
              </td>
            </tr>
          </table>
        `;

        const htmlCorreo = `
          <div style="font-family: Arial, Helvetica, sans-serif; max-width: 640px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 10px; overflow: hidden;">
            ${encabezadoHtml}

            <div style="padding: 20px;">
              <div style="background: #f0fdfa; border: 1px solid #99f6e4; border-left: 4px solid #0d9488; border-radius: 8px; padding: 14px 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                  <h3 style="margin: 0; font-size: 15px; color: #0f766e;">Cargos generados</h3>
                  <span style="background: #ccfbf1; color: #115e59; font-size: 12px; font-weight: 700; padding: 3px 8px; border-radius: 999px;">
                    Cantidad: ${cargosAlumno.length}
                  </span>
                </div>
                <ul style="margin: 0; padding-left: 18px; font-size: 13px;">${itemsCargosHtml}</ul>
              </div>

              ${seccionDeudaHtml}
              ${formasPagoHtml}
              ${SeccionPaginaHtml}   
            </div>

            <div style="background: #f3f4f6; padding: 12px 20px; font-size: 12px; color: #6b7280; text-align: center; border-top: 1px solid #e5e7eb;">
              Mensaje automático generado por ${nombreEscuela}
            </div>
          </div>
        `;

        const idsTransacciones = [
          ...new Set(
            cargosAlumno
              .map((d) => d.id_transaccion_cc)
              .filter((id) => id !== null && id !== undefined)
          )
        ];

        try {
          //await enviarMail(null, 'cuevabros@gmail.com', `Aviso de generación de cargos - ${nombreEscuela}`, htmlCorreo, null, idEstablecimiento);
          await enviarMail(null, correoDestino, `Aviso de generación de cargos - ${nombreEscuela}`, htmlCorreo, null, idEstablecimiento);

          if (idsTransacciones.length > 0) {
            await pool.query(
              `UPDATE public.transaccion_cuenta_corriente
                  SET notificado_mail = true,
                      fecha_notificacion_mail = COALESCE(fecha_notificacion_mail, NOW())
                WHERE id_transaccion_cc = ANY($1::bigint[])`,
              [idsTransacciones]
            );
          }

        } catch (errMail) {
          console.error(`Error al enviar correo a ${correoDestino} en GenerarPagos:`, errMail);
        }
      }
    }

    return {
      exito: true,
      resumen: { generados, noGenerados },
      detallesGenerados,
      detallesNoGenerados
    };
  } catch (error) {
    console.error("Error en GenerarPagos:", error.message, error);
    await client.query("ROLLBACK");
    console.error("Error en GenerarPagos:", error);
    throw error;
  } finally {
    client.release();
  }
}




async AlumnosPendientes({ cuota, anio, incluirNoRegulares, id_establecimiento }) {

    const parametro = 'importe_mensual_cuota';
    const resultParam = await pool.query(
      `select valor from parametros_sistema where parametro = $1 and ($2::int IS NULL or id_establecimiento = $2)`, 
      [parametro, id_establecimiento || null]
    );
    const importeActualVal = Number(resultParam.rows[0]?.valor).toFixed(2);

    let sql = `
        WITH doc_priorizado AS (
            SELECT 
                persdoc.id_persona,
                persdoc.numero,
                tipdoc.nombre_corto AS tipo_documento,
                ROW_NUMBER() OVER (
                    PARTITION BY persdoc.id_persona 
                    ORDER BY 
                        CASE 
                            WHEN UPPER(tipdoc.nombre) = 'DNI' THEN 1
                            WHEN UPPER(tipdoc.nombre) = 'CUIL' THEN 2
                            ELSE 3 
                        END
                ) AS orden_prioridad
            FROM persona_tipo_documento persdoc
            INNER JOIN tipo_documento tipdoc ON persdoc.id_tipo_documento = tipdoc.id_tipo_documento
        )
        SELECT 
            acc.id_alumno_cc,
            alu.id_alumno,
            pers.apellidos AS apellido, 
            pers.nombres AS nombre,
            doc.tipo_documento AS tipo_documento,
            doc.numero AS documento,
            acc.descripcion AS cuota,
            acc.cuota AS cuotaid,
            tcc_pos.importe AS "importeActual"
        FROM alumno_cuenta_corriente acc
        INNER JOIN alumno alu ON acc.id_alumno = alu.id_alumno
        INNER JOIN persona pers ON alu.id_persona = pers.id_persona
        LEFT JOIN doc_priorizado doc ON pers.id_persona = doc.id_persona AND doc.orden_prioridad = 1
        INNER JOIN transaccion_cuenta_corriente tcc_pos 
            ON acc.id_alumno_cc = tcc_pos.id_alumno_cc 
           AND tcc_pos.importe > 0
        WHERE acc.id_cargo_cuenta_corriente = 2 
          AND NOT EXISTS (
            SELECT 1 
            FROM transaccion_cuenta_corriente tcc 
            WHERE tcc.id_alumno_cc = acc.id_alumno_cc 
              AND (tcc.importe < 0 OR tcc.importe = ${importeActualVal})
          )
          AND UPPER(TRIM(pers.activo)) = 'S'
    `;

    const values = [];

    if (id_establecimiento) {
        values.push(id_establecimiento);
        sql += ` AND alu.id_establecimiento = $${values.length}`;
    }

    // Filtro por alumnos regulares ('S')
    if (incluirNoRegulares !== 'true' && incluirNoRegulares !== true) {
        sql += ` AND UPPER(TRIM(alu.regular)) = 'S'`;
    }

    const strCuota = cuota ? String(cuota).trim() : '';
    const strAnio = anio ? String(anio).trim() : '';

    if (strCuota !== '' && strAnio !== '') {
        const cuotaConCero = strCuota.padStart(2, '0');
        const cuotaNum = Number(strCuota);
        const codigoCuota = `${cuotaConCero}${strAnio}`;

        values.push(codigoCuota);
        const p1 = values.length;

        values.push(`%${cuotaNum}%${strAnio}%`);
        const p2 = values.length;

        sql += ` AND (TRIM(acc.cuota) = $${p1} OR acc.descripcion ILIKE $${p2})`;

    } else if (strCuota !== '') {
        const cuotaConCero = strCuota.padStart(2, '0');
        const cuotaNum = Number(strCuota);

        values.push(`${cuotaConCero}%`);
        const p1 = values.length;

        values.push(`%${cuotaNum}%`);
        const p2 = values.length;

        sql += ` AND (TRIM(acc.cuota) LIKE $${p1} OR acc.descripcion ILIKE $${p2})`;

    } else if (strAnio !== '') {
        values.push(`%${strAnio}%`);
        const p1 = values.length;

        sql += ` AND (TRIM(acc.cuota) LIKE $${p1} OR acc.descripcion ILIKE $${p1})`;
    }

    // Agregar el ordenamiento por apellido, nombre y cuota
    sql += ` ORDER BY pers.apellidos ASC, pers.nombres ASC, acc.cuota ASC`;

    // Ejecución utilizando la conexión propia del ContainerPg (this.pool o pool)
    const queryExec = this.pool ? this.pool : pool;
    const result = await queryExec.query(sql, values);
    
    return result.rows;
}



async ActualizarImporte(objeto) {
 // console.log("Procesando actualización:", objeto);

  // 1. Usar siempre 'client' para mantener la transacción
  const client = await pool.connect();

  const detallesGenerados = []; 
  const detallesNoGenerados = []; 

  try {
    await client.query("BEGIN");

    function getFormattedDate() {
        const now = new Date();
        
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const seconds = String(now.getSeconds()).padStart(2, '0');
        const ms = String(now.getMilliseconds()).padStart(3, '0');

        return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}.${ms}000`;
      }

    for (const item of objeto.alumnos) {
      try {
        // 2. Ejecutar el UPDATE una sola vez usando 'client'
        await client.query(
          `UPDATE transaccion_cuenta_corriente 
           SET importe = $1, importe_actualizado = $4, fecha_actualizacion_importe = $5   
           WHERE id_alumno_cc = $2 AND importe = $3`,
          [
            objeto.valorCuotaAplicar,
            item.id_alumno_cc,
            item.importeActualVal,
            true,
            getFormattedDate()
          ]
        );

        // 3. Consulta de datos del alumno con la prioridad de documento
        const resAlumno = await client.query(`
          WITH doc_priorizado AS (
              SELECT 
                  ptd.id_persona,
                  ptd.numero AS numero_documento,
                  td.nombre AS tipo_documento_largo,
                  td.nombre_corto AS tipo_documento,
                  ROW_NUMBER() OVER (
                      PARTITION BY ptd.id_persona 
                      ORDER BY 
                          CASE 
                              WHEN UPPER(TRIM(td.nombre)) = 'DNI' OR UPPER(TRIM(td.nombre_corto)) = 'DNI' THEN 1
                              WHEN UPPER(TRIM(td.nombre)) = 'CUIL' OR UPPER(TRIM(td.nombre_corto)) = 'CUIL' THEN 2
                              ELSE 3
                          END
                  ) AS rn
              FROM persona_tipo_documento ptd
              INNER JOIN tipo_documento td ON ptd.id_tipo_documento = td.id_tipo_documento
          )
          SELECT 
              a.*, 
              p.*, 
              dp.tipo_documento, 
              dp.tipo_documento_largo,
              dp.numero_documento
          FROM alumno a
          INNER JOIN persona p ON a.id_persona = p.id_persona
          LEFT JOIN doc_priorizado dp ON p.id_persona = dp.id_persona AND dp.rn = 1
          WHERE a.id_alumno = $1;
        `, [item.id_alumno]);

        const datosAlumno = resAlumno.rows[0];

        if (datosAlumno) {
          // 4. Mapear apellido/nombre singular que viene de la tabla persona
          detallesGenerados.push({
            apellidos: datosAlumno.apellidos || datosAlumno.apellidos,
            nombres: datosAlumno.nombres || datosAlumno.nombres,
            tipo_documento: datosAlumno.tipo_documento,
            numero_documento: datosAlumno.numero_documento,
            importeAnterior: item.importeActualVal,
            nuevoImporte: objeto.valorCuotaAplicar
          });
        }

      } catch (errItem) {
        // 5. Si falla un alumno individual, se acumula en no generados y NO rompe el bucle
        detallesNoGenerados.push({
          apellidos: item.apellidos,
          nombres: item.nombres,
          tipo_documento: item.tipo_documento,
          numero_documento: item.numero_documento,
          motivo: errItem.message || 'Error al actualizar registro'
        });
      }
    }

    await client.query("COMMIT");

  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release(); // Liberar la conexión
  }

  // 6. Retornar con las claves que espera el Frontend ('detallesGenerados')
  return {
    ok: true,
    generados: detallesGenerados.length,
    noGenerados: detallesNoGenerados.length,
    detallesGenerados,
    detallesNoGenerados
  };
}


  async getEstadoDeuda(id) {

    try {

      const objetoBuscado = await pool.query(
        `SELECT  
            a.id_alumno,
            a.legajo,
            CONCAT(p.apellidos, ' ', p.nombres) AS NombreAlumno,
            g.nombre AS Grado, 
            COUNT(DISTINCT acc.id_alumno_cc) AS cantidad_cuotas_adeudadas,
            SUM(tcc.importe) AS SaldoTotal

        FROM transaccion_cuenta_corriente tcc
        INNER JOIN alumno_cuenta_corriente acc ON acc.id_alumno_cc = tcc.id_alumno_cc
        INNER JOIN alumno a ON a.id_alumno = acc.id_alumno
        INNER JOIN persona p ON p.id_persona = a.id_persona
        INNER JOIN (
            SELECT id_alumno, MAX(id_grado) AS ultGrado
            FROM alumno_datos_cursada
            GROUP BY id_alumno
        ) AS adc ON adc.id_alumno = a.id_alumno
        INNER JOIN grado g ON g.id_grado = adc.ultGrado

        WHERE a.id_alumno = $1 

        GROUP BY 
            a.id_alumno,
            a.legajo,
            p.apellidos,
            p.nombres,
            g.nombre
        HAVING SUM(tcc.importe) > 0;
        `,
       [id],
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

  async TipoUsuarios() {
    try {
      const objetoBuscado = await pool.query(`select * from tipos_usuarios`);
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }

async Usuarios(busqueda, identidadeducativa) {
  try { // 1. Abrir el bloque try
    const query = `
WITH personas_documentos AS (
    SELECT 
        u.id_usuario AS id_usuario,
        per.id_persona AS id_persona,
        per.apellidos,
        per.nombres,
        per.id_localidad_nacimiento AS id_localidad_nacimiento,
        ln.nombre AS localidad_nacimiento,
        per.id_localidad_residencia AS id_localidad_residencia,
        lr.nombre AS localidad_residencia,
        per.id_nacionalidad AS id_nacionalidad,
        n.nombre AS nacionalidad,
        u.usuario,
        u.email,
        doc.nombre_corto AS "tipoDocumento",
        ptd.numero AS "numeroDocumento",
        u.idtipousuario AS "idTipoUsuario",
        tu.tipousuario AS "tipousuario",
        u.activo,
        u.imagen,
        s.id_sexo,
        s.nombre AS "sexo",
        per.fecha_nacimiento AS fecha_nacimiento,
        per.telefono AS telefono,
        ROW_NUMBER() OVER (
            PARTITION BY u.id_usuario 
            ORDER BY 
                CASE UPPER(doc.nombre_corto)
                    WHEN 'DNI'  THEN 1
                    WHEN 'CUIL' THEN 2
                    WHEN 'CUIT' THEN 3
                    ELSE 4
                END
        ) AS rn
    FROM usuarios u
    INNER JOIN persona per          ON per.id_persona = u.id_persona
    INNER JOIN tipos_usuarios tu    ON u.idtipousuario = tu.idtipousuario
    -- 1. Relación con persona_allegado y alumno
    LEFT JOIN persona_allegado pa   ON per.id_persona = pa.id_persona
    LEFT JOIN alumno a              ON pa.id_alumno = a.id_alumno
    -- 2. Relación con usuario_entidades
    LEFT JOIN usuario_entidades ue  ON u.id_usuario = ue.id_usuario
    -- 3. Datos complementarios (LEFT JOINs)
    LEFT JOIN persona_tipo_documento ptd ON per.id_persona = ptd.id_persona
    LEFT JOIN tipo_documento doc        ON ptd.id_tipo_documento = doc.id_tipo_documento
    LEFT JOIN persona_sexo ps           ON per.id_persona = ps.id_persona
    LEFT JOIN sexo s                    ON ps.id_sexo = s.id_sexo
    LEFT JOIN localidad ln              ON per.id_localidad_nacimiento = ln.id_localidad
    LEFT JOIN localidad lr              ON per.id_localidad_residencia = lr.id_localidad
    LEFT JOIN nacionalidad n            ON per.id_nacionalidad = n.id_nacionalidad
    -- 4. Filtro por establecimiento $2 (ya sea por entidad del usuario o por establecimiento del alumno)
    WHERE (ue.identidadeducativa = $2 OR a.id_establecimiento = $2)
)
SELECT 
    id_usuario, id_persona, apellidos, nombres, 
    id_localidad_nacimiento, localidad_nacimiento, 
    id_localidad_residencia, localidad_residencia, 
    id_nacionalidad, nacionalidad, usuario, email, 
    "tipoDocumento", "numeroDocumento", "idTipoUsuario", 
    "tipousuario", activo, imagen, id_sexo, sexo, 
    fecha_nacimiento, telefono
FROM personas_documentos
WHERE rn = 1
  AND (
      $1::text IS NULL 
      OR $1::text = '' 
      OR apellidos ILIKE '%' || $1 || '%'
      OR nombres ILIKE '%' || $1 || '%'
      OR usuario ILIKE '%' || $1 || '%'
      OR "numeroDocumento" ILIKE '%' || $1 || '%'
  )
ORDER BY apellidos, nombres;
    `;

    // 4. Un solo arreglo con ambos parámetros: [$1, $2]
    const resultado = await pool.query(query, [busqueda || '', identidadeducativa]);
    
    // 5. Retornar sólo los datos (rows)
    return resultado.rows; 
  } catch (error) {
    throw error; // Re-lanzar el error para que lo atrape el controllerUsuarios
  }
}


async TutoresSinUsuario(busqueda, identidadeducativa) {
  try { // 1. Abrir el bloque try
    const query = `
WITH tutores_id AS (
    -- Etapa 1: Obtiene IDs únicos de personas vinculadas a alumnos de la sede $2
    -- (Elimina duplicación por tener múltiples hijos/allegados)
    SELECT DISTINCT pa.id_persona
    FROM persona_allegado pa
    INNER JOIN alumno a ON a.id_alumno = pa.id_alumno
    WHERE a.id_establecimiento = $2
      AND NOT EXISTS (
          SELECT 1 
          FROM usuarios u 
          WHERE u.id_persona = pa.id_persona
      )
),
tutores_con_documento AS (
    -- Etapa 2: Le asigna EXACTAMENTE 1 documento a cada id_persona (priorizando DNI)
    -- (Elimina duplicación por tener DNI + CUIL + CUIT)
    SELECT DISTINCT ON (t.id_persona)
        per.id_persona,
        per.apellidos,
        per.nombres,
        doc.nombre_corto AS "tipoDocumento",
        ptd.numero AS "numeroDocumento"
    FROM tutores_id t
    INNER JOIN persona per ON per.id_persona = t.id_persona AND activo <> 'B'
    LEFT JOIN persona_tipo_documento ptd ON per.id_persona = ptd.id_persona
    LEFT JOIN tipo_documento doc ON ptd.id_tipo_documento = doc.id_tipo_documento
    ORDER BY 
        t.id_persona,
        CASE UPPER(doc.nombre_corto)
            WHEN 'DNI'  THEN 1
            WHEN 'CUIL' THEN 2
            WHEN 'CUIT' THEN 3
            ELSE 4
        END ASC
),
tutores_unicos_dni AS (
    -- Etapa 3: Colapsa personas físicas repetidas en la base con diferente id_persona pero mismo DNI
    SELECT DISTINCT ON (COALESCE(NULLIF("numeroDocumento", ''), id_persona::text))
        id_persona,
        apellidos,
        nombres,
        "tipoDocumento",
        "numeroDocumento"
    FROM tutores_con_documento
    ORDER BY COALESCE(NULLIF("numeroDocumento", ''), id_persona::text), id_persona ASC
)
SELECT id_persona, apellidos, nombres, "tipoDocumento", "numeroDocumento"
FROM tutores_unicos_dni
WHERE (
    $1::text IS NULL 
    OR $1::text = '' 
    OR apellidos ILIKE '%' || $1 || '%'
    OR nombres ILIKE '%' || $1 || '%'
    OR "numeroDocumento" ILIKE '%' || $1 || '%'
)
ORDER BY apellidos, nombres;
    `;

    // 4. Un solo arreglo con ambos parámetros: [$1, $2]
    const resultado = await pool.query(query, [busqueda || '', identidadeducativa]);
    
    // 5. Retornar sólo los datos (rows)
    return resultado.rows; 
  } catch (error) {
    throw error; // Re-lanzar el error para que lo atrape el controllerUsuarios
  }
}


async CrearUsuario(objeto) {
  //console.log("Objeto recibido para alta:", objeto);

  // 1. Solicitar un cliente dedicado del pool para manejar la transacción
  const client = await pool.connect();

  try {
    // Iniciar la transacción en esta conexión
    await client.query("BEGIN");

    // -----------------------------------------------------------------
    // PASO 1: Comprobar si el NOMBRE DE USUARIO ya existe
    // -----------------------------------------------------------------
    const queryCheckUsuario = `SELECT u.id_usuario FROM usuarios u, usuario_entidades ue WHERE u.id_usuario = ue.id_usuario AND u.usuario = $1 and ue.identidadeducativa = $2;`;
    const resUsuarioExistente = await client.query(queryCheckUsuario, [objeto.usuario, objeto.identidadeducativa]);

    if (resUsuarioExistente.rows.length > 0) {
      const error = new Error("El nombre de usuario ya existe. Por favor ingrese uno diferente.");
      error.code = 'USUARIO_DUPLICADO';
      throw error; // Salta directamente al catch y ejecuta ROLLBACK
    }

    // -----------------------------------------------------------------
    // PASO 2: Comprobar si la Persona y su Documento ya existen
    // -----------------------------------------------------------------
    const idTipoDoc = objeto.idTipoDocumento ? parseInt(objeto.idTipoDocumento) : null;
    const numDoc = objeto.numeroDocumento || null;

    let idPersona = null;
    let personaExistia = false;

    if (idTipoDoc && numDoc) {
      const queryCheckDoc = `
        SELECT id_persona 
        FROM persona_tipo_documento 
        WHERE id_tipo_documento = $1 AND numero = $2;
      `;
      const resDocExistente = await client.query(queryCheckDoc, [idTipoDoc, numDoc]);

      if (resDocExistente.rows.length > 0) {
        // 🟢 La persona y su documento YA existen: reutilizamos id_persona
        idPersona = resDocExistente.rows[0].id_persona;
        personaExistia = true;
      }
    }

    // NOS FIJAMOS SI LA PERSONA YA TIENE UN USUARIO
    if (personaExistia) {
      const queryCheckUsr = `
        SELECT id_persona 
        FROM usuarios u, usuario_entidades ue 
        WHERE id_persona = $1 AND u.id_usuario = ue.id_usuario AND ue.identidadeducativa = $2;
      `;
      const resUsrExistente = await client.query(queryCheckUsr, [idPersona, objeto.identidadeducativa]);

      if (resUsrExistente.rows.length > 0) {
        const error = new Error("La persona ya tiene usuario.");
        error.code = 'PERSONA_CON_USUARIO';
        throw error; // Salta directamente al catch y ejecuta ROLLBACK
      }
    }

    // -----------------------------------------------------------------
    // PASO 3: Si la persona NO existía, la creamos con su documento
    // -----------------------------------------------------------------
    if (!idPersona) {
      // a) Datos para la tabla personas
      const persona = {
        apellidos: objeto.apellido || null,
        nombres: objeto.nombre || null,
        id_sexo: objeto.id_sexo ? parseInt(objeto.id_sexo) : null,
        correo_electronico: objeto.email || null,
        recibe_notif_x_correo: 'S',
        fecha_nacimiento: objeto.fechaNacimiento || objeto.fecha_nacimiento,
        telefono: objeto.telefono,
        id_localidad_nacimiento: objeto.id_localidad_nacimiento,
        id_localidad_residencia: objeto.id_localidad_residencia,
        id_nacionalidad: objeto.id_nacionalidad,
        activo: 'S',
        es_alumno: null,
        usuario: objeto.usuario,
        fecha_alta: new Date(),
        usuario_sistema: objeto.usuario_sistema,
        fecha_ultima_modificacion: new Date()
      };

      // Crear persona reutilizando el cliente en la transacción
      const resPersona = await this.createPerson(persona, client);
      idPersona = resPersona.id_persona;

      // b) Registrar Documento de la nueva persona
      const documento = {
        id_persona: idPersona,
        id_tipo_documento: idTipoDoc,
        numero: numDoc,
        activo: 'S',
        fecha_alta: new Date(),
        usuario_sistema: objeto.usuario_sistema || null
      };

      await this.registrarDocumentoPersona(documento, client);
    }

    const queryCheckUsuarioOtrainstitucion = `
    SELECT * FROM usuarios u, persona per, persona_tipo_documento ptd, usuario_entidades ue
    WHERE per.id_persona = ptd.id_persona 
    and u.id_persona = per.id_persona
    and u.id_usuario = ue.id_usuario
    and ptd.id_tipo_documento = $1                  
    and ptd.numero = $2                   
    and ue.identidadeducativa != $3;`;
    const resUsuarioExistenteOtraInstitucion = await client.query(queryCheckUsuarioOtrainstitucion, [objeto.idTipoDocumento, objeto.numeroDocumento, objeto.identidadeducativa]);

    // -----------------------------------------------------------------
    // PASO 4: Crear Registro en la Tabla Usuarios u obtener existente
    // -----------------------------------------------------------------
    let id_usuario = null; // 👈 Declaramos id_usuario AQUÍ para que tenga alcance en toda la función

    if (resUsuarioExistente.rows.length === 0 && resUsuarioExistenteOtraInstitucion.rows.length === 0) {
      const queryUsuario = `
        INSERT INTO usuarios (
          usuario,
          password_hash,
          nombre,
          email,
          activo,
          fecha_creacion,
          ultimo_login,
          idtipousuario,
          identidadeducativa,
          id_persona,
          imagen
        ) VALUES (
          $1,
          crypt($2, gen_salt('bf')),
          $3,
          $4,
          $5,
          clock_timestamp()::timestamp,
          $6,
          $7,
          $8,
          $9,
          $10
        ) 
        RETURNING id_usuario;
      `;

      const nombreMostrar = objeto.nombreAMostrar || `${objeto.apellido || ''}, ${objeto.nombre || ''}`.trim();

      const valoresUsuario = [
        objeto.usuario || null,
        objeto.password || null,
        nombreMostrar,
        objeto.email || null,
        objeto.activo !== undefined ? objeto.activo : true,
        null,
        objeto.idTipoUsuario ? parseInt(objeto.idTipoUsuario) : null,
        objeto.identidadeducativa ? parseInt(objeto.identidadeducativa) : null,
        idPersona,
        objeto.imagenUrl || objeto.imagen || null
      ];

      const resUsuario = await client.query(queryUsuario, valoresUsuario);
      id_usuario = resUsuario.rows[0].id_usuario; // 👈 Le asignamos el valor
    } else if (resUsuarioExistenteOtraInstitucion.rows.length > 0) {
      // 🟢 Si el usuario ya existe en otra institución, reutilizamos su ID
      id_usuario = resUsuarioExistenteOtraInstitucion.rows[0].id_usuario; // 👈 Corrección de la variable
    }

    // Registrar en usuario_entidades si corresponde
    if (id_usuario) {
      const queryUsuarioEntidades = `
        INSERT INTO usuario_entidades (
          id_usuario,
          identidadeducativa,
          activo,
          fecha_alta
        ) VALUES (
          $1,
          $2,
          $3,
          clock_timestamp()::timestamp
        ) 
        RETURNING id_usuario_entidad;
      `;

      const valoresUsuarioEntidad = [
        id_usuario,
        objeto.identidadeducativa ? parseInt(objeto.identidadeducativa) : null,
        true
      ];

      await client.query(queryUsuarioEntidades, valoresUsuarioEntidad);
    }

    // Confirmar la transacción
    await client.query("COMMIT");

    // Retornamos id_usuario y personaExistia al final
    return {
      id_usuario: id_usuario,
      personaExistia: personaExistia
    };

  } catch (error) {
    // Si algo falla, se revierten todos los inserts intermedios
    await client.query("ROLLBACK");
    console.error("❌ Error en transacción CrearUsuario:", error);
    throw error;
  } finally {
    // Liberar la conexión al pool
    client.release();
  }
}



async CrearUsuarioEnMasa(objeto) {
  const query = `
    WITH personas_documentos AS (
        SELECT 
            per.id_persona,
            ptd.numero AS usuario,
            per.apellidos || ', ' || per.nombres AS nombre,
            per.correo_electronico AS email,
            ROW_NUMBER() OVER (
                PARTITION BY per.id_persona 
                ORDER BY 
                    CASE UPPER(doc.nombre_corto)
                        WHEN 'DNI'  THEN 1
                        WHEN 'CUIL' THEN 2
                        WHEN 'CUIT' THEN 3
                        ELSE 4
                    END
            ) AS rn
        FROM persona per
        INNER JOIN persona_tipo_documento ptd ON per.id_persona = ptd.id_persona
        INNER JOIN tipo_documento doc ON ptd.id_tipo_documento = doc.id_tipo_documento
        WHERE per.id_persona = ANY($1::int[])
    ),
    nuevos_usuarios AS (
        INSERT INTO usuarios (
            usuario,
            password_hash,
            nombre,
            email,
            activo,
            fecha_creacion,
            ultimo_login,
            idtipousuario,
            identidadeducativa,
            id_persona,
            imagen
        )
        SELECT 
            pd.usuario,
            crypt(pd.usuario, gen_salt('bf')) AS password_hash,
            pd.nombre,
            pd.email,
            true AS activo,
            clock_timestamp()::timestamp AS fecha_creacion,
            NULL AS ultimo_login,
            3 AS idtipousuario,
            $2 AS identidadeducativa,
            pd.id_persona,
            null
        FROM personas_documentos pd
        WHERE pd.rn = 1
        RETURNING id_usuario, usuario, id_persona, identidadeducativa
    ),
    insert_usuario_entidades AS (
        INSERT INTO usuario_entidades (
            id_usuario,
            identidadeducativa,
            activo,
            fecha_alta
        )
        SELECT 
            nu.id_usuario,
            nu.identidadeducativa,
            true AS activo,
            clock_timestamp()::timestamp AS fecha_alta
        FROM nuevos_usuarios nu
    )
    SELECT 
        id_usuario, 
        usuario, 
        id_persona
    FROM nuevos_usuarios;
  `;

  try {
        await pool.query("BEGIN");

    // Normaliza el array de IDs (soporta [45, 46] o [{id_persona: 45}, ...])
    const idsArray = objeto.tutoresIds
      .map((item) => parseInt(typeof item === 'object' ? (item.id_persona ?? item.id) : item))
      .filter(Boolean);

    if (idsArray.length === 0) {
      throw new Error("No se enviaron IDs de personas válidos para procesar.");
    }

    // Ejecución masiva en una sola consulta
    const resultado = await pool.query(query, [
      idsArray, 
      objeto.identidadeducativa
    ]);

    console.log(`✅ Usuarios creados exitosamente: ${resultado.rowCount}`);
    
    await pool.query("COMMIT");

    return resultado.rows;

  } catch (error) {
    console.error("❌ Error al crear usuarios en masa en PostgreSQL:", error);
    await pool.query("ROLLBACK");
    throw error;
  }
}


  async sexo() {
    try {
      const objetoBuscado = await pool.query(
        `select * from sexo`
      );
      return objetoBuscado.rows;
    } catch (error) {
      throw error;
    }
  }


  async ActualizarUsuario(objeto) {
//console.log(objeto)
  const {
    id_persona,
    id_usuario,
    usuario,
    nombreAMostrar,
    email,
    activo,
    idTipoUsuario,
    imagenUrl,
    password,
    identidadeducativa,
    apellido,
    nombre,
    id_sexo,
    fechaNacimiento,
    telefono,
    id_localidad_nacimiento,
    id_localidad_residencia,
    id_nacionalidad,
    numeroDocumento,
    idTipoDocumento,
    usuario_sistema
  } = objeto;


 const persona = {
    apellidos: apellido,
    nombres: nombre,
    id_sexo,
    fecha_nacimiento: fechaNacimiento,
    correo_electronico: email,
    recibe_notif_x_correo: 'S',
    telefono,
    usuario,
    id_localidad_nacimiento,
    id_localidad_residencia,
    id_nacionalidad,
    usuario_alta: usuario_sistema
 }

 const persona_documento = {
    id_tipo_documento: idTipoDocumento,
    numero: numeroDocumento,
    activo: 'A',
    usuario_alta: usuario_sistema
 }


  try {
    await pool.query("BEGIN");

    // 1. VALIDACIÓN PREVIA (Antes de realizar cualquier UPDATE)
    if (idTipoUsuario !== 3 && id_persona) {
      const existe = await pool.query(
        `SELECT 1 
         FROM persona_tipo_documento 
         WHERE id_tipo_documento = $1 
           AND numero = $2 
           AND id_persona <> $3`,
        [idTipoDocumento, numeroDocumento, id_persona]
      );

      // Si existe algún registro para OTRA persona, interrumpimos inmediatamente
      if (existe.rows.length > 0) {
        throw new Error('Ya existe una persona registrada con ese tipo y número de documento.');
      }

     const existeUsuario = await pool.query(
        `SELECT 1 
         FROM usuarios 
         WHERE usuario = $1 
           AND id_persona <> $2`,
        [usuario, id_persona]
      );

      // Si existe algún registro con el mismo nombre de Usuario, interrumpimos inmediatamente
      if (existeUsuario.rows.length > 0) {
        throw new Error('Ya existe un usuario con ese nombre.');
      }

    }

    
    // 1. UPDATE en la tabla 'usuarios'
    if (password && password.trim() !== '') {
      // Si el payload incluye nueva contraseña (recuerda aplicar bcrypt o hashing aquí)
      await pool.query(
        `UPDATE usuarios 
         SET 
           usuario = $1,
           nombre = $2,
           email = $3,
           activo = $4,
           idtipousuario = $5,
           id_persona = $6,
           imagen = $7,
           password_hash = crypt($8, gen_salt('bf')),
           identidadeducativa = $9
         WHERE id_usuario = $10`,
        [
          usuario,
          nombreAMostrar,
          email,
          activo,
          idTipoUsuario ? Number(idTipoUsuario) : null,
          id_persona ? Number(id_persona) : null,
          imagenUrl,
          password,  // Usar contraseña hasheada aquí
          identidadeducativa,
          id_usuario
        ]
      );
    } else {
      // Si NO se modifica la contraseña
      await pool.query(
        `UPDATE usuarios 
         SET 
           usuario = $1,
           nombre = $2,
           email = $3,
           activo = $4,
           idtipousuario = $5,
           id_persona = $6,
           imagen = $7,
           identidadeducativa = $8
         WHERE id_usuario = $9`,
        [
          usuario,
          nombreAMostrar,
          email,
          activo,
          idTipoUsuario ? Number(idTipoUsuario) : null,
          id_persona ? Number(id_persona) : null,
          imagenUrl,
          identidadeducativa,
          id_usuario
        ]
      );
    }

  if (idTipoUsuario !== 3) {
        // 2. UPDATE opcional en la tabla 'personas' (si id_persona viene informado)
    if (id_persona) {
      const id = await pool.query('select id_persona_tipo_documento from persona_tipo_documento where id_persona = $1', [id_persona])
//console.log(id.rows[0].id_persona_tipo_documento)
      persona_documento.id_persona_tipo_documento = id.rows[0].id_persona_tipo_documento;
//console.log(persona_documento)
      
    await this.updatePersons(persona, id_persona)
    await this.actualizarDocumentoPersona(persona_documento)
    }
    await pool.query("COMMIT");

    return 'Usuario y persona actualizados correctamente';
  } else
    return 'Usuario actualizado correctamente';


  } catch (error) {
    console.error('Error al actualizar usuario:', error);
    await client.query("ROLLBACK");
    throw error;
  }

  }


  async EliminarUsuario(objeto) {
   //console.log(objeto)
    try {

     //  await pool.query("BEGIN")

      const objetoBuscado = await pool.query(`select * from usuarios u left join usuario_entidades ue ON u.id_usuario = ue.id_usuario
                                                            where u.id_usuario = $1`, [objeto.id]);
      const tipoUsuario = await pool.query(`select idtipousuario from usuarios where id_usuario = $1`, [objeto.id]);
      const id_persona = await pool.query(`select id_persona from usuarios where id_usuario = $1`, [objeto.id]);


      if (objetoBuscado.rows.length > 1) {
        await pool.query(`delete from usuario_entidades where id_usuario = $1 and identidadeducativa = $2`, [objeto.id, objeto.identidadeducativa]);
      } else {
         if(objetoBuscado.rows.length === 1) {
           await pool.query(`delete from usuario_entidades where id_usuario = $1 and identidadeducativa = $2`, [objeto.id, objeto.identidadeducativa]);
           await pool.query(`delete from usuarios where id_usuario = $1 and identidadeducativa = $2`, [objeto.id, objeto.identidadeducativa]);
         }
      }

      if (tipoUsuario.rows.length > 0 && Number(tipoUsuario.rows[0].idtipousuario) !== 3) {
            await pool.query(`delete from persona_sexo where id_persona = $1`, [id_persona.rows[0].id_persona]);
            await pool.query(`delete from persona_tipo_documento where id_persona = $1`, [id_persona.rows[0].id_persona]);
            await pool.query(`delete from persona where id_persona = $1`, [id_persona.rows[0].id_persona]);
      }

   //   await pool.query("COMMIT");
      return objetoBuscado.rows;
    } catch (error) {
    //  await pool.query("ROLLBACK");
      throw error;
    }
  }


  async getPerfilUsuario(id_usuario) {
    try {
      const result = await pool.query(
        `SELECT
            u.id_usuario,
            u.usuario,
            u.nombre,
            u.email,
            u.activo,
            u.idtipousuario,
            TU.tipousuario,
            u.identidadeducativa,
            EE.entidadeducativa,
            u.imagen,
            u.id_persona,
            COALESCE(P.apellidos, '') AS apellidos,
            COALESCE(P.nombres, '') AS nombres,
            COALESCE(td.numero, '') AS numero_documento,
            tdoc.nombre_corto AS tipo_documento
         FROM usuarios u
         INNER JOIN public.entidades_educativas EE ON EE.identidadeducativa = u.identidadeducativa
         INNER JOIN public.tipos_usuarios TU ON TU.idtipousuario = u.idtipousuario
         LEFT JOIN persona P ON (P.id_persona = u.id_persona OR P.usuario = u.usuario)
         LEFT JOIN (
             SELECT td1.id_persona, td1.numero, td1.id_tipo_documento,
                    ROW_NUMBER() OVER (
                        PARTITION BY td1.id_persona 
                        ORDER BY CASE WHEN td1.id_tipo_documento = 8 THEN 0 ELSE 1 END ASC, td1.id_persona_tipo_documento ASC
                    ) AS rn
             FROM persona_tipo_documento td1
         ) td ON td.id_persona = P.id_persona AND td.rn = 1
         LEFT JOIN tipo_documento tdoc ON tdoc.id_tipo_documento = td.id_tipo_documento
         WHERE u.id_usuario = $1
           AND u.activo = true`,
        [id_usuario]
      );
      return result.rows[0] || null;
    } catch (error) {
      throw error;
    }
  }

  async actualizarPerfilUsuario(id_usuario, { imagenUrl, password }) {
    try {
          await pool.query("BEGIN");

      if (password && password.trim() !== '') {
        await pool.query(
          `UPDATE usuarios
           SET imagen = $1,
               password_hash = crypt($2, gen_salt('bf'))
           WHERE id_usuario = $3`,
          [imagenUrl || null, password.trim(), id_usuario]
        );
      } else {
        await pool.query(
          `UPDATE usuarios
           SET imagen = $1
           WHERE id_usuario = $2`,
          [imagenUrl || null, id_usuario]
        );
      }
          await pool.query("COMMIT");

      return await this.getPerfilUsuario(id_usuario);
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }



  async BuscarPorDocumento(id_tipo_documento, numero_documento, identidadeducativa) {
      try {
          const consulta = await pool.query(
            `SELECT p.*, ps.*, u.*, ue.*, pd.id_tipo_documento 
            FROM persona p
            INNER JOIN persona_tipo_documento pd ON p.id_persona = pd.id_persona
            INNER JOIN persona_sexo ps ON p.id_persona = ps.id_persona
            LEFT JOIN usuarios u ON p.id_persona = u.id_persona
            LEFT JOIN usuario_entidades ue ON u.id_usuario = ue.id_usuario and ue.identidadeducativa = $3
            WHERE pd.id_tipo_documento = $1 AND pd.numero = $2`,
            [id_tipo_documento, numero_documento, identidadeducativa]
          );

          if (consulta.rows.length > 0) {
            return ({ existe: true, persona: consulta.rows[0] });
          }

          return ({ existe: false });
        } catch (error) {
          console.error('Error al buscar persona:', error);
          return ({ mensaje: 'Error interno del servidor' });
        }
  }



  async ejecutarReporte(tipoReporte, parametros) {
    try {
      const res = await pool.query(
        'SELECT fn_obtener_listado($1, $2::jsonb) AS fila;',
        [tipoReporte, JSON.stringify(parametros || {})]
      );
      return res.rows.map(r => r.fila);
    } catch (error) {
      console.error('Error en ejecutarReporte:', error);
      throw error;
    }
  }


// =========================================================
  // HELPERS DE VALIDACIÓN ACADÉMICA
  // =========================================================

  async _divisionEnUso(client, id_division, id_establecimiento, nombreDivision) {
    const { rowCount } = await client.query(
      `SELECT 1
       FROM alumno_datos_cursada adc
       LEFT JOIN alumno a ON a.id_alumno = adc.id_alumno
       WHERE adc.id_division = $1
          OR (
            adc.id_division IS NULL
            AND a.id_establecimiento = $2
            AND LOWER(TRIM(adc.division)) = LOWER(TRIM($3))
          )
       LIMIT 1`,
      [id_division, id_establecimiento, nombreDivision || ""]
    );
    return rowCount > 0;
  }

  async _nivelEnUso(client, id_nivel) {
    // 1. Verificar si tiene grados asociados
    const enGrados = await client.query(
      `SELECT 1 FROM grado WHERE id_nivel = $1 LIMIT 1`,
      [id_nivel]
    );
    if (enGrados.rowCount > 0) return true;

    // 2. Verificar si está en cursada a través de algún grado
    const enCursada = await client.query(
      `SELECT 1
       FROM alumno_datos_cursada adc
       INNER JOIN grado g ON g.id_grado = adc.id_grado
       WHERE g.id_nivel = $1
       LIMIT 1`,
      [id_nivel]
    );
    return enCursada.rowCount > 0;
  }

  async _gradoEnUso(client, id_grado) {
    // 1. Verificar si tiene alumnos en cursada
    const enCursada = await client.query(
      `SELECT 1 FROM alumno_datos_cursada WHERE id_grado = $1 LIMIT 1`,
      [id_grado]
    );
    if (enCursada.rowCount > 0) return true;

    // 2. Verificar si otro grado lo tiene configurado como grado siguiente
    const comoSiguiente = await client.query(
      `SELECT 1 FROM grado WHERE id_grado_siguiente = $1 LIMIT 1`,
      [id_grado]
    );
    return comoSiguiente.rowCount > 0;
  }

  async _anioEnUso(client, id_anio, id_establecimiento, anioNumero) {
    const { rowCount } = await client.query(
      `SELECT 1
       FROM alumno_datos_cursada adc
       LEFT JOIN alumno a ON a.id_alumno = adc.id_alumno
       WHERE adc.anio_cursada = $1
          OR (a.id_establecimiento = $2 AND adc.anio_cursada = $3)
       LIMIT 1`,
      [id_anio, id_establecimiento, anioNumero]
    );
    return rowCount > 0;
  }

  // =========================================================
  // 1. NIVELES
  // =========================================================

  async crearNivel(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const nombre = String(objeto.nombre || "").trim();
      const nombreCorto = String(objeto.nombre_corto || "").trim();
      const idEstablecimiento = Number(objeto.id_establecimiento);

      if (!nombre || !nombreCorto || !idEstablecimiento) {
        throw crearErrorValidacion("Complete nombre, nombre corto y establecimiento.", 400);
      }

      const duplicado = await client.query(
        `SELECT 1 FROM nivel
         WHERE id_establecimiento = $1
           AND (LOWER(TRIM(nombre)) = LOWER($2) OR LOWER(TRIM(nombre_corto)) = LOWER($3))
         LIMIT 1`,
        [idEstablecimiento, nombre, nombreCorto]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe un nivel con ese nombre o nombre corto en el establecimiento seleccionado.`
        );
      }

      const resultado = await client.query(
        `INSERT INTO nivel (nombre, nombre_corto, observaciones, id_establecimiento)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [nombre, nombreCorto, objeto.observaciones || null, idEstablecimiento]
      );

      await client.query("COMMIT");
      return [resultado.rows[0]];
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en crearNivel:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async updateNivel(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idNivel = Number(objeto.id || objeto.id_nivel);
      const nombre = String(objeto.nombre || "").trim();
      const nombreCorto = String(objeto.nombre_corto || "").trim();
      const nuevoEstablecimiento = Number(objeto.id_establecimiento);

      const actualRes = await client.query(
        `SELECT id_nivel, nombre, nombre_corto, id_establecimiento FROM nivel WHERE id_nivel = $1`,
        [idNivel]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("El nivel educativo no existe.", 404);
      }

      const actual = actualRes.rows[0];

      // No cambiar de establecimiento si ya está siendo usado
      if (Number(actual.id_establecimiento) !== nuevoEstablecimiento) {
        const enUso = await this._nivelEnUso(client, idNivel);
        if (enUso) {
          throw crearErrorValidacion(
            "No se puede cambiar de establecimiento porque este nivel ya tiene grados o alumnos asociados."
          );
        }
      }

      // No duplicar nombre o nombre corto en el establecimiento destino
      const duplicado = await client.query(
        `SELECT 1 FROM nivel
         WHERE id_establecimiento = $1
           AND id_nivel <> $2
           AND (LOWER(TRIM(nombre)) = LOWER($3) OR LOWER(TRIM(nombre_corto)) = LOWER($4))
         LIMIT 1`,
        [nuevoEstablecimiento, idNivel, nombre, nombreCorto]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe otro nivel con ese nombre o nombre corto en el establecimiento seleccionado.`
        );
      }

      const objetoBuscado = await client.query(
        `UPDATE nivel
         SET nombre = $2, nombre_corto = $3, observaciones = $4, id_establecimiento = $5
         WHERE id_nivel = $1
         RETURNING *`,
        [idNivel, nombre, nombreCorto, objeto.observaciones || null, nuevoEstablecimiento]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en updateNivel:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteNivel(id) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idNivel = Number(id);
      const actualRes = await client.query(
        `SELECT id_nivel FROM nivel WHERE id_nivel = $1`,
        [idNivel]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("El nivel educativo no existe.", 404);
      }

      const enUso = await this._nivelEnUso(client, idNivel);
      if (enUso) {
        throw crearErrorValidacion(
          "No se puede eliminar el nivel educativo porque tiene grados o cursadas de alumnos asociados."
        );
      }

      const objetoBuscado = await client.query(
        `DELETE FROM nivel WHERE id_nivel = $1 RETURNING *`,
        [idNivel]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en deleteNivel:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  // =========================================================
  // 2. DIVISIONES
  // =========================================================

  async crearDivision(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const division = String(objeto.division || "").trim();
      const idEstablecimiento = Number(objeto.id_establecimiento);

      if (!division || !idEstablecimiento) {
        throw crearErrorValidacion("Debe ingresar el nombre de la división y el establecimiento.", 400);
      }

      const duplicado = await client.query(
        `SELECT 1 FROM divisiones
         WHERE id_establecimiento = $1
           AND LOWER(TRIM(division)) = LOWER($2)
         LIMIT 1`,
        [idEstablecimiento, division]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe la división "${division}" en el establecimiento seleccionado.`
        );
      }

      const resultado = await client.query(
        `INSERT INTO divisiones (division, id_establecimiento)
         VALUES ($1, $2)
         RETURNING *`,
        [division, idEstablecimiento]
      );

      await client.query("COMMIT");
      return [resultado.rows[0]];
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en crearDivision:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async updateDivision(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idDivision = Number(objeto.id || objeto.id_division);
      const division = String(objeto.division || "").trim();
      const nuevoEstablecimiento = Number(objeto.id_establecimiento);

      const actualRes = await client.query(
        `SELECT id_division, division, id_establecimiento
         FROM divisiones
         WHERE id_division = $1`,
        [idDivision]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("La división no existe.", 404);
      }

      const actual = actualRes.rows[0];

      // No cambiar de establecimiento si está usada en alumno_datos_cursada
      if (Number(actual.id_establecimiento) !== nuevoEstablecimiento) {
        const enUso = await this._divisionEnUso(
          client,
          idDivision,
          actual.id_establecimiento,
          actual.division
        );
        if (enUso) {
          throw crearErrorValidacion(
            "No se puede cambiar de establecimiento porque esta división ya está siendo utilizada en la cursada de alumnos."
          );
        }
      }

      // No duplicar división en el establecimiento destino
      const duplicado = await client.query(
        `SELECT 1 FROM divisiones
         WHERE id_establecimiento = $1
           AND id_division <> $2
           AND LOWER(TRIM(division)) = LOWER($3)
         LIMIT 1`,
        [nuevoEstablecimiento, idDivision, division]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe la división "${division}" en el establecimiento seleccionado.`
        );
      }

      const objetoBuscado = await client.query(
        `UPDATE divisiones
         SET division = $2, id_establecimiento = $3
         WHERE id_division = $1
         RETURNING *`,
        [idDivision, division, nuevoEstablecimiento]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en updateDivision:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteDivision(id) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idDivision = Number(id);
      const actualRes = await client.query(
        `SELECT id_division, division, id_establecimiento
         FROM divisiones
         WHERE id_division = $1`,
        [idDivision]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("La división no existe.", 404);
      }

      const actual = actualRes.rows[0];

      const enUso = await this._divisionEnUso(
        client,
        idDivision,
        actual.id_establecimiento,
        actual.division
      );

      if (enUso) {
        throw crearErrorValidacion(
          "No se puede eliminar la división porque ya está asignada a alumnos en cursada."
        );
      }

      const objetoBuscado = await client.query(
        `DELETE FROM divisiones WHERE id_division = $1 RETURNING *`,
        [idDivision]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en deleteDivision:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  // =========================================================
  // 3. GRADOS
  // =========================================================

  async crearGrado(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const nombre = String(objeto.nombre || "").trim();
      const nombreCorto = String(objeto.nombre_corto || "").trim();
      const idNivel = Number(objeto.id_nivel);
      const jerarquia = Number(objeto.jerarquia || 0);
      const idGradoSiguiente = objeto.id_grado_siguiente ? Number(objeto.id_grado_siguiente) : null;
      const idEstablecimiento = Number(objeto.id_establecimiento);

      if (!nombre || !nombreCorto || !idNivel || !idEstablecimiento) {
        throw crearErrorValidacion("Complete los campos obligatorios del grado.", 400);
      }

      // Validar que el nivel pertenezca al mismo establecimiento
      const nivelValido = await client.query(
        `SELECT 1 FROM nivel WHERE id_nivel = $1 AND id_establecimiento = $2`,
        [idNivel, idEstablecimiento]
      );
      if (nivelValido.rowCount === 0) {
        throw crearErrorValidacion(
          "El nivel académico seleccionado no pertenece al establecimiento elegido.",
          400
        );
      }

      // Validar grado siguiente en el mismo establecimiento
      if (idGradoSiguiente) {
        const sigValido = await client.query(
          `SELECT 1 FROM grado WHERE id_grado = $1 AND id_establecimiento = $2`,
          [idGradoSiguiente, idEstablecimiento]
        );
        if (sigValido.rowCount === 0) {
          throw crearErrorValidacion(
            "El grado siguiente seleccionado no pertenece al establecimiento elegido.",
            400
          );
        }
      }

      // No duplicar nombre de grado dentro del mismo establecimiento
      const duplicado = await client.query(
        `SELECT 1 FROM grado
         WHERE id_establecimiento = $1
           AND LOWER(TRIM(nombre)) = LOWER($2)
         LIMIT 1`,
        [idEstablecimiento, nombre]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe el grado "${nombre}" en el establecimiento seleccionado.`
        );
      }

      const resultado = await client.query(
        `INSERT INTO grado (
           nombre, nombre_corto, observaciones, id_nivel, jerarquia, id_grado_siguiente, id_establecimiento
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          nombre,
          nombreCorto,
          objeto.observaciones || null,
          idNivel,
          jerarquia,
          idGradoSiguiente,
          idEstablecimiento,
        ]
      );

      await client.query("COMMIT");
      return [resultado.rows[0]];
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en crearGrado:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async updateGrado(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idGrado = Number(objeto.id || objeto.id_grado);
      const nombre = String(objeto.nombre || "").trim();
      const nombreCorto = String(objeto.nombre_corto || "").trim();
      const idNivel = Number(objeto.id_nivel);
      const jerarquia = Number(objeto.jerarquia || 0);
      const idGradoSiguiente = objeto.id_grado_siguiente ? Number(objeto.id_grado_siguiente) : null;
      const nuevoEstablecimiento = Number(objeto.id_establecimiento);

      const actualRes = await client.query(
        `SELECT id_grado, id_establecimiento FROM grado WHERE id_grado = $1`,
        [idGrado]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("El grado no existe.", 404);
      }

      const actual = actualRes.rows[0];

      // No cambiar de establecimiento si está usado en alumno_datos_cursada o como grado siguiente
      if (Number(actual.id_establecimiento) !== nuevoEstablecimiento) {
        const enUso = await this._gradoEnUso(client, idGrado);
        if (enUso) {
          throw crearErrorValidacion(
            "No se puede cambiar de establecimiento porque este grado ya está en uso en cursadas o como grado siguiente."
          );
        }
      }

      // Validar nivel perteneciente al establecimiento destino
      const nivelValido = await client.query(
        `SELECT 1 FROM nivel WHERE id_nivel = $1 AND id_establecimiento = $2`,
        [idNivel, nuevoEstablecimiento]
      );
      if (nivelValido.rowCount === 0) {
        throw crearErrorValidacion(
          "El nivel académico seleccionado no pertenece al establecimiento elegido.",
          400
        );
      }

      if (idGradoSiguiente) {
        if (idGradoSiguiente === idGrado) {
          throw crearErrorValidacion("Un grado no puede ser su propio grado siguiente.", 400);
        }
        const sigValido = await client.query(
          `SELECT 1 FROM grado WHERE id_grado = $1 AND id_establecimiento = $2`,
          [idGradoSiguiente, nuevoEstablecimiento]
        );
        if (sigValido.rowCount === 0) {
          throw crearErrorValidacion(
            "El grado siguiente seleccionado no pertenece al establecimiento elegido.",
            400
          );
        }
      }

      // No duplicar nombre en el establecimiento destino
      const duplicado = await client.query(
        `SELECT 1 FROM grado
         WHERE id_establecimiento = $1
           AND id_grado <> $2
           AND LOWER(TRIM(nombre)) = LOWER($3)
         LIMIT 1`,
        [nuevoEstablecimiento, idGrado, nombre]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe el grado "${nombre}" en el establecimiento seleccionado.`
        );
      }

      const objetoBuscado = await client.query(
        `UPDATE grado
         SET nombre = $2, nombre_corto = $3, observaciones = $4,
             id_nivel = $5, jerarquia = $6, id_grado_siguiente = $7, id_establecimiento = $8
         WHERE id_grado = $1
         RETURNING *`,
        [
          idGrado,
          nombre,
          nombreCorto,
          objeto.observaciones || null,
          idNivel,
          jerarquia,
          idGradoSiguiente,
          nuevoEstablecimiento,
        ]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en updateGrado:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteGrado(id) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idGrado = Number(id);
      const actualRes = await client.query(
        `SELECT id_grado FROM grado WHERE id_grado = $1`,
        [idGrado]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("El grado no existe.", 404);
      }

      const enUso = await this._gradoEnUso(client, idGrado);
      if (enUso) {
        throw crearErrorValidacion(
          "No se puede eliminar el grado porque tiene alumnos en cursada o está configurado como grado siguiente."
        );
      }

      const objetoBuscado = await client.query(
        `DELETE FROM grado WHERE id_grado = $1 RETURNING *`,
        [idGrado]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en deleteGrado:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  // =========================================================
  // 4. AÑOS LECTIVOS (Con control de único Activo)
  // =========================================================

  async crearAnioCursado(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const anioNum = Number(objeto.anio);
      const estado = String(objeto.estado || "A").trim().toUpperCase();
      const idEstablecimiento = Number(objeto.id_establecimiento);
      const fechaInicio = objeto.fecha_inicio;
      const fechaFin = objeto.fecha_fin;

      if (!anioNum || !fechaInicio || !fechaFin || !idEstablecimiento) {
        throw crearErrorValidacion("Complete todos los campos obligatorios del año lectivo.", 400);
      }

      if (fechaInicio > fechaFin) {
        throw crearErrorValidacion("La fecha de inicio no puede ser posterior a la fecha de fin.", 400);
      }

      // 1. No permitir año duplicado en el mismo establecimiento
      const duplicado = await client.query(
        `SELECT 1 FROM anio
         WHERE id_establecimiento = $1 AND anio = $2
         LIMIT 1`,
        [idEstablecimiento, anioNum]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `El año lectivo ${anioNum} ya existe en el establecimiento seleccionado.`
        );
      }

      // 2. Control: solo puede haber UN año Activo ('A') por establecimiento
      if (estado === "A") {
        const activoExistente = await client.query(
          `SELECT anio FROM anio
           WHERE id_establecimiento = $1 AND TRIM(estado) = 'A'
           LIMIT 1`,
          [idEstablecimiento]
        );

        if (activoExistente.rowCount > 0) {
          throw crearErrorValidacion(
            `Ya existe un año lectivo Activo (${activoExistente.rows[0].anio}) en este establecimiento. Debe desactivarlo antes de activar otro.`
          );
        }
      }

      const resultado = await client.query(
        `INSERT INTO anio (anio, estado, fecha_inicio, fecha_fin, id_establecimiento)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [anioNum, estado, fechaInicio, fechaFin, idEstablecimiento]
      );

      await client.query("COMMIT");
      return [resultado.rows[0]];
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en crearAnioCursado:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async updateAnioCursado(objeto) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idAnio = Number(objeto.id || objeto.id_anio);
      const anioNum = Number(objeto.anio);
      const estado = String(objeto.estado || "A").trim().toUpperCase();
      const nuevoEstablecimiento = Number(objeto.id_establecimiento);
      const fechaInicio = objeto.fecha_inicio;
      const fechaFin = objeto.fecha_fin;

      if (fechaInicio && fechaFin && fechaInicio > fechaFin) {
        throw crearErrorValidacion("La fecha de inicio no puede ser posterior a la fecha de fin.", 400);
      }

      const actualRes = await client.query(
        `SELECT id_anio, anio, estado, id_establecimiento
         FROM anio
         WHERE id_anio = $1`,
        [idAnio]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("El año lectivo no existe.", 404);
      }

      const actual = actualRes.rows[0];

      // 1. No cambiar de establecimiento si está usado en alumno_datos_cursada
      if (Number(actual.id_establecimiento) !== nuevoEstablecimiento) {
        const enUso = await this._anioEnUso(
          client,
          idAnio,
          actual.id_establecimiento,
          actual.anio
        );
        if (enUso) {
          throw crearErrorValidacion(
            "No se puede cambiar de establecimiento porque este año lectivo ya tiene alumnos con cursada registrada."
          );
        }
      }

      // 2. No permitir año duplicado en el establecimiento destino
      const duplicado = await client.query(
        `SELECT 1 FROM anio
         WHERE id_establecimiento = $1
           AND id_anio <> $2
           AND anio = $3
         LIMIT 1`,
        [nuevoEstablecimiento, idAnio, anioNum]
      );

      if (duplicado.rowCount > 0) {
        throw crearErrorValidacion(
          `El año lectivo ${anioNum} ya existe en el establecimiento seleccionado.`
        );
      }

      // 3. Control: solo puede haber UN año Activo ('A') por establecimiento
      if (estado === "A") {
        const activoExistente = await client.query(
          `SELECT anio FROM anio
           WHERE id_establecimiento = $1
             AND id_anio <> $2
             AND TRIM(estado) = 'A'
           LIMIT 1`,
          [nuevoEstablecimiento, idAnio]
        );

        if (activoExistente.rowCount > 0) {
          throw crearErrorValidacion(
            `Ya existe un año lectivo Activo (${activoExistente.rows[0].anio}) en este establecimiento. Debe desactivarlo antes de activar otro.`
          );
        }
      }

      const objetoBuscado = await client.query(
        `UPDATE anio
         SET anio = $2, estado = $3, fecha_inicio = $4, fecha_fin = $5, id_establecimiento = $6
         WHERE id_anio = $1
         RETURNING *`,
        [idAnio, anioNum, estado, fechaInicio, fechaFin, nuevoEstablecimiento]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en updateAnioCursado:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteAnioCursado(id) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const idAnio = Number(id);
      const actualRes = await client.query(
        `SELECT id_anio, anio, id_establecimiento
         FROM anio
         WHERE id_anio = $1`,
        [idAnio]
      );

      if (actualRes.rowCount === 0) {
        throw crearErrorValidacion("El año lectivo no existe.", 404);
      }

      const actual = actualRes.rows[0];

      const enUso = await this._anioEnUso(
        client,
        idAnio,
        actual.id_establecimiento,
        actual.anio
      );

      if (enUso) {
        throw crearErrorValidacion(
          "No se puede eliminar el año lectivo porque tiene cursadas de alumnos registradas."
        );
      }

      const objetoBuscado = await client.query(
        `DELETE FROM anio WHERE id_anio = $1 RETURNING *`,
        [idAnio]
      );

      await client.query("COMMIT");
      return objetoBuscado;
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("❌ Error en deleteAnioCursado:", error.message);
      throw error;
    } finally {
      client.release();
    }
  }


 
async createEscuela(objeto) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const entidadeducativa = String(objeto.entidadeducativa || "").trim();
    const direccion = String(objeto.direccion || "").trim() || null;
    const numero = String(objeto.numero || "").trim() || null;
    const telefono = String(objeto.telefono || "").trim() || null;
    const localidad = String(objeto.localidad || "").trim() || null;
    const provincia = String(objeto.provincia || "").trim() || null;
    const departamento = String(objeto.departamento || "").trim() || null;
    const pais = String(objeto.pais || "").trim() || null;
    const cue = String(objeto.cue || "").trim() || null;
    const correo = String(objeto.correo || "").trim() || null;
    const claveAplicacionRaw = String(objeto.clave_aplicacion_email || "").replace(/\s+/g, "").trim() || null;
    const claveAplicacionEmail = claveAplicacionRaw ? cifrarClaveEmail(claveAplicacionRaw) : null;
    const apoderado = String(objeto.apoderado || "").trim() || null;
    const cuit = String(objeto.cuit || "").trim() || null;
    const logo = objeto.logo || null;
    const cp = String(objeto.cp || "").trim() || null;

    if (!entidadeducativa) {
      throw crearErrorValidacion("Complete el nombre de la entidad educativa.", 400);
    }

    // No duplicar nombre de entidad educativa
    const duplicadoNombre = await client.query(
      `SELECT 1 FROM entidades_educativas
       WHERE LOWER(TRIM(entidadeducativa)) = LOWER($1)
       LIMIT 1`,
      [entidadeducativa]
    );

    if (duplicadoNombre.rowCount > 0) {
      throw crearErrorValidacion(
        `Ya existe la entidad educativa "${entidadeducativa}".`,
        400
      );
    }

    // No duplicar CUE (si se ingresó)
    if (cue) {
      const duplicadoCue = await client.query(
        `SELECT 1 FROM entidades_educativas
         WHERE TRIM(cue) = $1
         LIMIT 1`,
        [cue]
      );

      if (duplicadoCue.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe una entidad educativa registrada con el CUE "${cue}".`,
          400
        );
      }
    }

    // No duplicar CUIT (si se ingresó)
    if (cuit) {
      const duplicadoCuit = await client.query(
        `SELECT 1 FROM entidades_educativas
         WHERE TRIM(cuit) = $1
         LIMIT 1`,
        [cuit]
      );

      if (duplicadoCuit.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe una entidad educativa registrada con el CUIT "${cuit}".`,
          400
        );
      }
    }

    const resultado = await client.query(
      `INSERT INTO entidades_educativas (
         entidadeducativa, direccion, numero, telefono,
         localidad, provincia, departamento, pais,
         cue, correo, clave_aplicacion_email, apoderado, cuit, logo, cp
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        entidadeducativa,
        direccion,
        numero,
        telefono,
        localidad,
        provincia,
        departamento,
        pais,
        cue,
        correo,
        claveAplicacionEmail,
        apoderado,
        cuit,
        logo,
        cp,
      ]
    );

    await client.query("COMMIT");
    return [resultado.rows[0]];
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error en createEscuela:", error.message);
    throw error;
  } finally {
    client.release();
  }
}


async actualizarEscuela(objeto) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const identidadeducativa = Number(objeto.identidadeducativa);
    const entidadeducativa = String(objeto.entidadeducativa || "").trim();
    const direccion = String(objeto.direccion || "").trim() || null;
    const numero = String(objeto.numero || "").trim() || null;
    const telefono = String(objeto.telefono || "").trim() || null;
    const localidad = String(objeto.localidad || "").trim() || null;
    const provincia = String(objeto.provincia || "").trim() || null;
    const pais = String(objeto.pais || "").trim() || null;
    const cue = String(objeto.cue || "").trim() || null;
    const correo = String(objeto.correo || "").trim() || null;
    const claveNuevaRaw = String(objeto.clave_aplicacion_email || "").replace(/\s+/g, "").trim() || null;
    const claveAplicacionEmail = claveNuevaRaw ? cifrarClaveEmail(claveNuevaRaw) : null;
    const apoderado = String(objeto.apoderado || "").trim() || null;
    const cuit = String(objeto.cuit || "").trim() || null;
    const logo = objeto.logo || null;
    const cp = String(objeto.cp || "").trim() || null;

    if (!identidadeducativa) {
      throw crearErrorValidacion("Falta el ID de la entidad educativa.", 400);
    }

    if (!entidadeducativa) {
      throw crearErrorValidacion("Complete el nombre de la entidad educativa.", 400);
    }

    // No duplicar nombre de entidad educativa (excluyendo el registro actual)
    const duplicadoNombre = await client.query(
      `SELECT 1 FROM entidades_educativas
       WHERE LOWER(TRIM(entidadeducativa)) = LOWER($1)
         AND identidadeducativa <> $2
       LIMIT 1`,
      [entidadeducativa, identidadeducativa]
    );

    if (duplicadoNombre.rowCount > 0) {
      throw crearErrorValidacion(
        `Ya existe la entidad educativa "${entidadeducativa}".`,
        400
      );
    }

    // No duplicar CUE (si se ingresó, excluyendo el registro actual)
    if (cue) {
      const duplicadoCue = await client.query(
        `SELECT 1 FROM entidades_educativas
         WHERE TRIM(cue) = $1
           AND identidadeducativa <> $2
         LIMIT 1`,
        [cue, identidadeducativa]
      );

      if (duplicadoCue.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe una entidad educativa registrada con el CUE "${cue}".`,
          400
        );
      }
    }

    // No duplicar CUIT (si se ingresó, excluyendo el registro actual)
    if (cuit) {
      const duplicadoCuit = await client.query(
        `SELECT 1 FROM entidades_educativas
         WHERE TRIM(cuit) = $1
           AND identidadeducativa <> $2
         LIMIT 1`,
        [cuit, identidadeducativa]
      );

      if (duplicadoCuit.rowCount > 0) {
        throw crearErrorValidacion(
          `Ya existe una entidad educativa registrada con el CUIT "${cuit}".`,
          400
        );
      }
    }

    const resultado = await client.query(
      `UPDATE entidades_educativas
       SET entidadeducativa = $1,
           direccion = $2,
           numero = $3,
           telefono = $4,
           localidad = $5,
           provincia = $6,
           pais = $7,
           cue = $8,
           correo = $9,
           clave_aplicacion_email = COALESCE($10, clave_aplicacion_email),
           apoderado = $11,
           cuit = $12,
           logo = $13,
           cp = $14
       WHERE identidadeducativa = $15
       RETURNING *`,
      [
        entidadeducativa,
        direccion,
        numero,
        telefono,
        localidad,
        provincia,
        pais,
        cue,
        correo,
        claveAplicacionEmail,
        apoderado,
        cuit,
        logo,
        cp,
        identidadeducativa,
      ]
    );

    if (resultado.rowCount === 0) {
      throw crearErrorValidacion("No se encontró la entidad educativa a actualizar.", 404);
    }

    await client.query("COMMIT");
    return [resultado.rows[0]];
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error en actualizarEscuela:", error.message);
    throw error;
  } finally {
    client.release();
  }
}

async eliminarEscuela(id) {
  //console.log(objeto)
  
  const client = await pool.connect();
  try {
    await client.query("BEGIN");


    // No duplicar nombre de entidad educativa
    const existe = await client.query(
      `SELECT 1 FROM alumno
       WHERE id_establecimiento = $1
       LIMIT 1`,
      [id]
    );

    const entidadeducativa = await client.query(
      `SELECT entidadeducativa FROM entidades_educativas
       WHERE identidadeducativa = $1
       LIMIT 1`,
      [id]
    );

    if (existe.rowCount > 0) {
      throw crearErrorValidacion(
        `Ya está siendo usada la entidad educativa "${entidadeducativa.rows[0].entidadeducativa}".`,
        400
      );
    }

 
    const resultado = await client.query(
      `DELETE FROM entidades_educativas WHERE identidadeducativa=$1`,
      [id]
    );

    await client.query("COMMIT");
    return [resultado.rows[0]];
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error en eliminarEscuela:", error.message);
    throw error;
  } finally {
    client.release();
  }
}

async createParametro(objeto) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const parametro = String(objeto.parametro || "").trim();
    const descripcion = String(objeto.descripcion || "").trim() || null;
    const desc_corta = String(objeto.desc_corta || "").trim() || null;
    const valor = String(objeto.valor ?? "").trim();
    const version_publicacion = String(objeto.version_publicacion || "").trim() || null;
    const id_establecimiento = Number(objeto.id_establecimiento || objeto.identidadeducativa) || null;

    if (!parametro) {
      throw crearErrorValidacion("Complete el nombre del parámetro.", 400);
    }

    if (!valor) {
      throw crearErrorValidacion("Complete el valor del parámetro.", 400);
    }

    if (!id_establecimiento) {
      throw crearErrorValidacion("Debe indicar la institución (id_establecimiento).", 400);
    }

    // No duplicar nombre de parámetro dentro de la misma institución
    const duplicadoParametro = await client.query(
      `SELECT 1 FROM parametros_sistema
       WHERE LOWER(TRIM(parametro)) = LOWER($1)
         AND id_establecimiento = $2
       LIMIT 1`,
      [parametro, id_establecimiento]
    );

    if (duplicadoParametro.rowCount > 0) {
      throw crearErrorValidacion(
        `Ya existe el parámetro "${parametro}" para esta institución.`,
        400
      );
    }

    const resultado = await client.query(
      `INSERT INTO parametros_sistema (
         parametro, descripcion, desc_corta, valor,
         version_publicacion, id_establecimiento
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        parametro,
        descripcion,
        desc_corta,
        valor,
        version_publicacion,
        id_establecimiento,
      ]
    );

    await client.query("COMMIT");
    return [resultado.rows[0]];
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error en createParametro:", error.message);
    throw error;
  } finally {
    client.release();
  }
}


async updateParametro(objeto) {
  //console.log(objeto)
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const parametroId = Number(objeto.id_parametro) || null;
    const parametro = String(objeto.parametro || "").trim();
    const descripcion = String(objeto.descripcion || "").trim() || null;
    const desc_corta = String(objeto.desc_corta || "").trim();
    const valor = String(objeto.valor ?? "").trim();
    const version_publicacion = String(objeto.version_publicacion || "").trim() || null;
    const id_establecimiento = Number(objeto.id_establecimiento || objeto.identidadeducativa) || null;

    if (!parametroId) {
      throw crearErrorValidacion("Identificador de parámetro inválido.", 400);
    }

    if (!parametro) {
      throw crearErrorValidacion("Complete el nombre del parámetro.", 400);
    }

    if (!desc_corta) {
      throw crearErrorValidacion("Complete la descripción corta del parámetro.", 400);
    }

    if (!valor) {
      throw crearErrorValidacion("Complete el valor del parámetro.", 400);
    }

    if (!id_establecimiento) {
      throw crearErrorValidacion("Debe indicar la institución (id_establecimiento).", 400);
    }

    // 1. Obtener el estado actual del registro para validar existencia y detectar cambios críticos
    const actualRes = await client.query(
      `SELECT id_parametro, parametro, valor, id_establecimiento
       FROM parametros_sistema
       WHERE id_parametro = $1
         AND id_establecimiento = $2
       FOR UPDATE`,
      [parametroId, id_establecimiento]
    );

    if (actualRes.rowCount === 0) {
      throw crearErrorValidacion(
        "El parámetro indicado no existe o no pertenece a la institución seleccionada.",
        404
      );
    }

    const registroActual = actualRes.rows[0];

    // 2. No duplicar nombre de parámetro dentro de la misma institución (excluyendo el propio id_parametro)
    const duplicadoParametro = await client.query(
      `SELECT 1 FROM parametros_sistema
       WHERE LOWER(TRIM(parametro)) = LOWER($1)
         AND id_establecimiento = $2
         AND id_parametro <> $3
       LIMIT 1`,
      [parametro, id_establecimiento, parametroId]
    );

    if (duplicadoParametro.rowCount > 0) {
      throw crearErrorValidacion(
        `Ya existe otro parámetro llamado "${parametro}" para esta institución.`,
        400
      );
    }

    // 3. Advertencia de auditoría en consola si cambian campos sensibles que gobiernan la lógica del sistema
    const cambioNombre = registroActual.parametro.trim() !== parametro;
    const cambioValor = String(registroActual.valor ?? "").trim() !== valor;

    if (cambioNombre || cambioValor) {
      console.warn(
        `⚠️ [AUDITORÍA PARÁMETROS] Modificación crítica en id_parametro=${parametroId} (Institución ${id_establecimiento}): ` +
        (cambioNombre ? `nombre "${registroActual.parametro}" -> "${parametro}". ` : "") +
        (cambioValor ? `valor "${registroActual.valor}" -> "${valor}".` : "")
      );
    }

    const resultado = await client.query(
      `UPDATE parametros_sistema
       SET parametro = $1,
           descripcion = $2,
           desc_corta = $3,
           valor = $4,
           version_publicacion = $5
       WHERE id_parametro = $6
         AND id_establecimiento = $7
       RETURNING *`,
      [
        parametro,
        descripcion,
        desc_corta,
        valor,
        version_publicacion,
        parametroId,
        id_establecimiento,
      ]
    );

    await client.query("COMMIT");
    return [resultado.rows[0]];
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error en updateParametro:", error.message);
    throw error;
  } finally {
    client.release();
  }
}


async deleteParametro(idOrObjeto, maybeIdEstablecimiento) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Soporta deleteParametro(id), deleteParametro(id, id_establecimiento) o deleteParametro({ id_parametro, id_establecimiento })
    const isObj = typeof idOrObjeto === "object" && idOrObjeto !== null;
    const parametroId = Number(
      isObj ? (idOrObjeto.id_parametro || idOrObjeto.id) : idOrObjeto
    ) || null;
    const idEstablecimiento = Number(
      isObj
        ? (idOrObjeto.id_establecimiento || idOrObjeto.identidadeducativa)
        : maybeIdEstablecimiento
    ) || null;

    if (!parametroId) {
      throw crearErrorValidacion("Identificador de parámetro inválido.", 400);
    }

    // 1. Verificar que el parámetro exista (y pertenezca a la institución si viene el filtro)
    const existente = await client.query(
      idEstablecimiento
        ? `SELECT id_parametro, parametro, id_establecimiento
           FROM parametros_sistema
           WHERE id_parametro = $1
             AND id_establecimiento = $2
           LIMIT 1`
        : `SELECT id_parametro, parametro, id_establecimiento
           FROM parametros_sistema
           WHERE id_parametro = $1
           LIMIT 1`,
      idEstablecimiento ? [parametroId, idEstablecimiento] : [parametroId]
    );

    if (existente.rowCount === 0) {
      throw crearErrorValidacion(
        "El parámetro indicado no existe o no pertenece a la institución seleccionada.",
        404
      );
    }

    const registro = existente.rows[0];

    // 2. Auditoría en consola antes de eliminar
    console.warn(
      `⚠️ [AUDITORÍA PARÁMETROS] Eliminando parámetro "${registro.parametro}" (id_parametro=${registro.id_parametro}, institución=${registro.id_establecimiento}).`
    );

    // 3. Eliminación definitiva
    const resultado = await client.query(
      idEstablecimiento
        ? `DELETE FROM parametros_sistema
           WHERE id_parametro = $1
             AND id_establecimiento = $2
           RETURNING *`
        : `DELETE FROM parametros_sistema
           WHERE id_parametro = $1
           RETURNING *`,
      idEstablecimiento ? [parametroId, idEstablecimiento] : [parametroId]
    );

    await client.query("COMMIT");
    return [resultado.rows[0]];
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error en deleteParametro:", error.message);
    throw error;
  } finally {
    client.release();
  }
}

async getNotificaciones({
  categoria = "ALL",
  canal = "ALL",
  estado = "ALL",
  q = "",
  page = 1,
  limit = 20,
} = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;

  const normCategoria = categoria && String(categoria).trim() !== "" ? String(categoria).trim() : "ALL";
  const normCanal     = canal && String(canal).trim() !== "" ? String(canal).trim() : "ALL";
  const normEstado    = estado && String(estado).trim() !== "" ? String(estado).trim() : "ALL";
  const qEscapado     = String(q ?? "").trim().replace(/[%_\\]/g, "\\$&");

  const sql = `
    WITH base AS (
        SELECT
            t.id_transaccion_cc AS id,
            t.id_alumno_cc,
            t.fecha_pago,
            t.importe,
            COALESCE(t.importe_actualizado, FALSE) AS importe_actualizado,
            t.numero_comprobante,
            t.punto_venta,
            t.comprobante_tipo,
            t.comprobante_numero,
            t.cae,
            t.codigo_error_debito,
            t.descripcion_error_debito,
            t.notificado_rechazo,
            t.fecha_notificacion_rechazo,
            t.notificado_whatsapp,
            t.fecha_notificacion_whatsapp,
            t.notificado_mail,
            t.fecha_notificacion_mail,

            TRIM(
                COALESCE(p_alu.apellidos, '') ||
                CASE WHEN p_alu.apellidos IS NOT NULL AND p_alu.nombres IS NOT NULL THEN ', ' ELSE '' END ||
                COALESCE(p_alu.nombres, '')
            ) AS alumno_nombre,

            COALESCE(
                NULLIF(TRIM(p_alu.correo_electronico), ''),
                contacto.email_allegado
            ) AS alumno_email,
            COALESCE(
                NULLIF(TRIM(p_alu.telefono), ''),
                contacto.tel_allegado
            ) AS alumno_whatsapp,

            (t.cae IS NOT NULL OR t.comprobante_numero IS NOT NULL) AS tiene_factura
        FROM transaccion_cuenta_corriente t
        JOIN alumno_cuenta_corriente acc
          ON acc.id_alumno = t.id_alumno_cc
        JOIN alumno a
          ON a.id_alumno = acc.id_alumno
        JOIN persona p_alu
          ON p_alu.id_persona = a.id_persona
        LEFT JOIN LATERAL (
            SELECT
                STRING_AGG(DISTINCT NULLIF(TRIM(p_all.correo_electronico), ''), ', ' ORDER BY NULLIF(TRIM(p_all.correo_electronico), '')) AS email_allegado,
                STRING_AGG(DISTINCT NULLIF(TRIM(p_all.telefono), ''), ', ' ORDER BY NULLIF(TRIM(p_all.telefono), '')) AS tel_allegado
            FROM persona_allegado pa
            JOIN persona p_all
              ON p_all.id_persona = pa.id_persona
            WHERE pa.id_alumno = a.id_alumno
        ) contacto ON TRUE
        WHERE (
            COALESCE(t.notificado_mail, FALSE)
            OR COALESCE(t.notificado_whatsapp, FALSE)
            OR COALESCE(t.notificado_rechazo, FALSE)
            OR t.codigo_error_debito IS NOT NULL
        )
    ),
    expandido AS (
        SELECT
            (b.id::text || ':email') AS id,
            b.id AS transaccion_id,
            b.fecha_notificacion_mail AS fecha_envio,
            CASE
                WHEN b.notificado_rechazo IS TRUE OR b.codigo_error_debito IS NOT NULL THEN 'DEBITO_RESULTADO'
                ELSE 'CARGO'
            END AS categoria,
            'email'::text AS canal,
            COALESCE(NULLIF(b.alumno_nombre, ''), 'Sin alumno') AS alumno_nombre,
            b.importe AS importe,
            b.importe_actualizado,
            NULLIF(
                CONCAT_WS(
                    '-',
                    NULLIF(b.comprobante_tipo::text, ''),
                    NULLIF(b.punto_venta::text, ''),
                    NULLIF(b.comprobante_numero::text, '')
                ),
                ''
            ) AS archivo_origen,
            b.alumno_email AS destinatario,
            CASE
                WHEN b.codigo_error_debito IS NOT NULL AND COALESCE(b.notificado_mail, FALSE) IS FALSE THEN 'ERROR'
                WHEN COALESCE(b.notificado_mail, FALSE) IS TRUE THEN 'ENVIADO'
                ELSE 'PENDIENTE'
            END AS estado,
            1 AS intentos,
            b.descripcion_error_debito AS ultimo_error,
            CASE
                WHEN b.tiene_factura THEN CONCAT('Factura / Pago (CAE ', COALESCE(b.cae::text, 's/n'), ')')
                ELSE 'Generación de cargo'
            END AS plantilla_o_asunto,
            NULL::text AS provider_message_id,
            b.tiene_factura,
            b.fecha_pago
        FROM base b
        WHERE COALESCE(b.notificado_mail, FALSE) IS TRUE
           OR (b.codigo_error_debito IS NOT NULL AND b.alumno_email IS NOT NULL)

        UNION ALL

        SELECT
            (b.id::text || ':whatsapp') AS id,
            b.id AS transaccion_id,
            b.fecha_notificacion_whatsapp AS fecha_envio,
            CASE
                WHEN b.notificado_rechazo IS TRUE OR b.codigo_error_debito IS NOT NULL THEN 'DEBITO_RESULTADO'
                ELSE 'CARGO'
            END AS categoria,
            'whatsapp'::text AS canal,
            COALESCE(NULLIF(b.alumno_nombre, ''), 'Sin alumno') AS alumno_nombre,
            b.importe AS importe,
            b.importe_actualizado,
            NULLIF(
                CONCAT_WS(
                    '-',
                    NULLIF(b.comprobante_tipo::text, ''),
                    NULLIF(b.punto_venta::text, ''),
                    NULLIF(b.comprobante_numero::text, '')
                ),
                ''
            ) AS archivo_origen,
            b.alumno_whatsapp AS destinatario,
            CASE
                WHEN b.codigo_error_debito IS NOT NULL AND COALESCE(b.notificado_whatsapp, FALSE) IS FALSE THEN 'ERROR'
                WHEN COALESCE(b.notificado_whatsapp, FALSE) IS TRUE THEN 'ENVIADO'
                ELSE 'PENDIENTE'
            END AS estado,
            1 AS intentos,
            b.descripcion_error_debito AS ultimo_error,
            CASE
                WHEN b.tiene_factura THEN CONCAT('Factura / Pago (CAE ', COALESCE(b.cae::text, 's/n'), ')')
                ELSE 'Generación de cargo'
            END AS plantilla_o_asunto,
            NULL::text AS provider_message_id,
            b.tiene_factura,
            b.fecha_pago
        FROM base b
        WHERE COALESCE(b.notificado_whatsapp, FALSE) IS TRUE
           OR (b.codigo_error_debito IS NOT NULL AND b.alumno_whatsapp IS NOT NULL)
    ),
    filtrado AS (
        SELECT *
        FROM expandido
        WHERE ($1::text = 'ALL' OR categoria = $1::text)
          AND ($2::text = 'ALL' OR canal     = $2::text)
          AND ($3::text = 'ALL' OR estado    = $3::text)
          AND (
              $4::text = '' OR
              alumno_nombre                ILIKE '%' || $4::text || '%' ESCAPE '\\' OR
              COALESCE(archivo_origen, '') ILIKE '%' || $4::text || '%' ESCAPE '\\' OR
              COALESCE(destinatario, '')   ILIKE '%' || $4::text || '%' ESCAPE '\\'
          )
    )
    SELECT
        (SELECT COUNT(*)::bigint FROM filtrado) AS total,
        f.id,
        f.transaccion_id,
        f.fecha_envio,
        f.categoria,
        f.canal,
        f.alumno_nombre,
        f.importe,
        f.importe_actualizado,
        f.archivo_origen,
        f.destinatario,
        f.estado,
        f.intentos,
        f.ultimo_error,
        f.plantilla_o_asunto,
        f.provider_message_id,
        f.tiene_factura,
        f.fecha_pago
    FROM filtrado f
    ORDER BY f.fecha_envio DESC NULLS LAST, f.transaccion_id DESC
    LIMIT $5::int OFFSET $6::int;
  `;

  const params = [normCategoria, normCanal, normEstado, qEscapado, safeLimit, offset];
  console.log("NOTIF PARAMS:", { normCategoria, normCanal, normEstado, qEscapado, safeLimit, offset });

  try {
    const { rows } = await pool.query(sql, params);

    return {
      items: rows,
      total: Number(rows[0]?.total ?? 0),
    };
  } catch (error) {
    if (error?.position) {
      const pos = Number(error.position);
      const start = Math.max(0, pos - 140);
      const end = Math.min(sql.length, pos + 140);
      error.sqlSnippet =
        sql.slice(start, pos) + " >>>HERE<<< " + sql.slice(pos, end);
    }
    throw error;
  }
}

}

export { ContainerPg };