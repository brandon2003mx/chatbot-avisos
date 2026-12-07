/**
 * Prueba del cambio de carrera desde el bot.
 *
 * Ejecuta el código real del bot contra el emulador de Firestore,
 * con un Telegram y un Resend simulados que sustituyen a fetch():
 * registran cada mensaje y cada correo, y nunca contactan a los
 * servicios reales. Uso, desde functions/:
 *
 *   firebase emulators:exec --only firestore \
 *     "node scripts/prueba-cambio-carrera.js"
 */

// Deben existir para construir los clientes, pero ninguna petición
// sale a Telegram ni a Resend: fetch queda reemplazado.
process.env.TELEGRAM_BOT_TOKEN = "000000:PRUEBA-CARRERA-SIN-TELEGRAM";
process.env.RESEND_API_KEY = "re_prueba_sin_resend";

const {db} = require("../src/config/firebase");
const {
  procesarActualizacion,
} = require("../src/services/registro/telegramRegistroService");

const PROYECTO = "chatbot-de-difusion";
const fetchOriginal = global.fetch;

const telegram = {llamadas: []};
const correos = [];
const resultados = [];

/**
 * Registra una verificación.
 *
 * @param {string} descripcion Qué se verifica.
 * @param {boolean} cumple Si se cumplió.
 */
function verificar(descripcion, cumple) {
  resultados.push([descripcion, Boolean(cumple)]);
  console.log(`${cumple ? "  OK   " : "  FALLA"} ${descripcion}`);
}

/**
 * Instala Telegram y Resend simulados como fetch global.
 */
function instalarServiciosSimulados() {
  const responder = (cuerpo) => new Response(
      JSON.stringify(cuerpo),
      {status: 200, headers: {"content-type": "application/json"}},
  );

  global.fetch = async (url, init) => {
    const direccion = String(url);

    if (direccion === "https://api.resend.com/emails") {
      const correo = JSON.parse(init.body);
      correos.push(correo);

      return responder({id: `correo-${correos.length}`});
    }

    if (!direccion.startsWith("https://api.telegram.org/")) {
      return fetchOriginal(url, init);
    }

    const metodo = direccion.split("/").pop();
    const campos = Object.fromEntries(new URLSearchParams(init.body));
    telegram.llamadas.push({metodo, chatId: campos.chat_id, campos});

    if (metodo === "sendMessage") {
      return responder({
        ok: true,
        result: {
          message_id: telegram.llamadas.length,
          chat: {id: Number(campos.chat_id)},
          text: campos.text,
        },
      });
    }

    if (["answerCallbackQuery", "editMessageReplyMarkup"].includes(metodo)) {
      return responder({ok: true, result: true});
    }

    throw new Error(`Método no simulado: ${metodo}`);
  };
}

/**
 * Borra todo del emulador de Firestore.
 *
 * @return {Promise<void>}
 */
async function limpiarFirestore() {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const url = `http://${host}/emulator/v1/projects/${PROYECTO}` +
    "/databases/(default)/documents";
  const respuesta = await fetchOriginal(url, {method: "DELETE"});

  if (!respuesta.ok) {
    throw new Error(`No se pudo limpiar Firestore: ${respuesta.status}`);
  }
}

/**
 * Crea dos carreras activas, con dos semestres y dos grupos cada una.
 *
 * @return {Promise<void>}
 */
async function sembrarCatalogo() {
  const carreras = {
    isc: "Ingeniería en Sistemas Computacionales",
    ind: "Ingeniería Industrial",
  };

  for (const [carreraId, nombre] of Object.entries(carreras)) {
    const carrera = db.collection("carreras").doc(carreraId);
    await carrera.set({nombre, activo: true});

    for (const numero of [1, 2]) {
      const semestre = carrera.collection("semestres").doc(String(numero));
      await semestre.set({numero, activo: true});

      for (const grupo of ["A", "B"]) {
        await semestre.collection("grupos").doc(grupo)
            .set({nombre: grupo, activo: true});
      }
    }
  }
}

/**
 * Registra un estudiante directamente en Firestore.
 *
 * @param {string} numControl Número de control.
 * @param {string} telegramId ID de Telegram.
 * @param {Object} [extra] Campos que reemplazan a los de ejemplo.
 * @return {Promise<void>}
 */
async function sembrarEstudiante(numControl, telegramId, extra = {}) {
  await db.collection("estudiantes").doc(numControl).set({
    numControl,
    nombre: `Estudiante ${numControl}`,
    telegramId,
    correoInstitucional: `l${numControl.toLowerCase()}@tuxtla.tecnm.mx`,
    correoVerificado: true,
    carreraId: "isc",
    semestreId: "1",
    grupoId: "A",
    fechaRegistro: new Date(),
    activo: true,
    ...extra,
  });
}

/**
 * Simula que el estudiante pulsa un botón.
 *
 * @param {string} telegramId ID de Telegram.
 * @param {string} data callback_data del botón.
 * @return {Promise<void>}
 */
function pulsar(telegramId, data) {
  return procesarActualizacion({
    update_id: Date.now(),
    callback_query: {
      id: `cb-${Date.now()}`,
      from: {id: Number(telegramId), first_name: "Prueba"},
      data,
      message: {message_id: 1, chat: {id: Number(telegramId)}},
    },
  });
}

/**
 * Simula que el estudiante escribe un mensaje.
 *
 * @param {string} telegramId ID de Telegram.
 * @param {string} text Texto del mensaje.
 * @return {Promise<void>}
 */
function escribir(telegramId, text) {
  return procesarActualizacion({
    update_id: Date.now(),
    message: {
      message_id: Date.now(),
      from: {id: Number(telegramId), first_name: "Prueba"},
      chat: {id: Number(telegramId)},
      text,
    },
  });
}

/**
 * Mensajes de texto enviados a un chat desde un punto.
 *
 * @param {number} desde Índice inicial en telegram.llamadas.
 * @param {string} telegramId ID de Telegram.
 * @return {Array<Object>}
 */
function mensajesDesde(desde, telegramId) {
  return telegram.llamadas.slice(desde).filter((l) =>
    l.metodo === "sendMessage" && l.chatId === telegramId);
}

/**
 * Texto del último mensaje enviado a un chat desde un punto.
 *
 * @param {number} desde Índice inicial en telegram.llamadas.
 * @param {string} telegramId ID de Telegram.
 * @return {string}
 */
function ultimoTexto(desde, telegramId) {
  const mensajes = mensajesDesde(desde, telegramId);
  return mensajes.length ? mensajes[mensajes.length - 1].campos.text : "";
}

/**
 * Código de 6 dígitos del último correo enviado.
 *
 * @return {string}
 */
function ultimoCodigo() {
  const correo = correos[correos.length - 1];
  return /código de verificación es: (\d{6})/.exec(correo.text)[1];
}

/**
 * Lee un estudiante por su número de control.
 *
 * @param {string} numControl Número de control.
 * @return {Promise<?Object>}
 */
async function estudiante(numControl) {
  const documento = await db.collection("estudiantes").doc(numControl).get();
  return documento.exists ? documento.data() : null;
}

/**
 * Lee el registro pendiente de un chat.
 *
 * @param {string} telegramId ID de Telegram.
 * @return {Promise<?Object>}
 */
async function pendiente(telegramId) {
  const documento = await db.collection("registrosPendientes")
      .doc(telegramId).get();
  return documento.exists ? documento.data() : null;
}

/**
 * Punto de entrada.
 *
 * @return {Promise<void>}
 */
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("Esta prueba solo corre con el emulador de Firestore.");
  }

  await limpiarFirestore();
  instalarServiciosSimulados();
  await sembrarCatalogo();

  const ana = "7000000001";
  await sembrarEstudiante("21270001", ana);

  console.log("\n=== Misma carrera, otro grupo");
  let desde = telegram.llamadas.length;
  let correosAntes = correos.length;
  await pulsar(ana, "editar:grupo:isc:1:B");
  let datos = await estudiante("21270001");

  verificar("se guarda al instante, sin preguntar ni enviar código",
      datos.grupoId === "B" && correos.length === correosAntes &&
      ultimoTexto(desde, ana).startsWith("✅ Información actualizada"));
  verificar("el número de control no cambia",
      datos.numControl === "21270001");

  console.log("\n=== Otra carrera: el bot pregunta");
  desde = telegram.llamadas.length;
  await pulsar(ana, "editar:grupo:ind:2:A");
  const pregunta = mensajesDesde(desde, ana).pop().campos;

  verificar("pregunta si cambió de carrera, con su número con C y su correo",
      pregunta.text.includes("¿Cambiaste de carrera") &&
      pregunta.text.includes("C21270001") &&
      pregunta.text.includes("lc21270001@tuxtla.tecnm.mx"));
  verificar("ofrece «Sí», «No, solo corrijo» y «Cancelar»",
      pregunta.reply_markup.includes("editar:cambiocarrera") &&
      pregunta.reply_markup.includes("editar:corregircarrera") &&
      pregunta.reply_markup.includes("editar:cancelar"));
  verificar("todavía no cambia nada ni envía correo",
      (await estudiante("21270001")).carreraId === "isc" &&
      correos.length === correosAntes);
  verificar("la selección queda guardada en el registro pendiente",
      (await pendiente(ana)).etapa === "confirmarCambioCarrera" &&
      (await pendiente(ana)).carreraId === "ind");

  console.log("\n=== «No, solo corrijo mi carrera»");
  desde = telegram.llamadas.length;
  await pulsar(ana, "editar:corregircarrera");
  datos = await estudiante("21270001");

  verificar("cambia carrera, semestre y grupo sin código",
      datos.carreraId === "ind" && datos.semestreId === "2" &&
      datos.grupoId === "A" && correos.length === correosAntes);
  verificar("conserva su número y su correo",
      datos.numControl === "21270001" &&
      datos.correoInstitucional === "l21270001@tuxtla.tecnm.mx");
  verificar("borra el registro pendiente", (await pendiente(ana)) === null);

  console.log("\n=== Botón viejo y «Cancelar»");
  desde = telegram.llamadas.length;
  await pulsar(ana, "editar:cambiocarrera");
  verificar("un botón viejo no hace nada y lo explica",
      ultimoTexto(desde, ana).startsWith("Esta opción ya no es válida") &&
      correos.length === correosAntes);

  await pulsar(ana, "editar:grupo:isc:1:A");
  await pulsar(ana, "editar:cancelar");
  verificar("«Cancelar» deja todo igual y borra el pendiente",
      (await estudiante("21270001")).carreraId === "ind" &&
      (await pendiente(ana)) === null);

  console.log("\n=== «Sí, cambié de carrera»");
  await pulsar(ana, "editar:grupo:isc:2:B");
  desde = telegram.llamadas.length;
  await pulsar(ana, "editar:cambiocarrera");

  verificar("envía el código al correo con la C",
      correos.length === correosAntes + 1 &&
      correos[correos.length - 1].to[0] === "lc21270001@tuxtla.tecnm.mx");
  verificar("avisa en el chat a qué correo lo envió",
      ultimoTexto(desde, ana).includes("lc21270001@tuxtla.tecnm.mx"));
  verificar("todavía no cambia nada",
      (await estudiante("21270001")).carreraId === "ind" &&
      (await estudiante("C21270001")) === null);

  desde = telegram.llamadas.length;
  await escribir(ana, "000000");
  verificar("un código incorrecto no cambia nada",
      ultimoTexto(desde, ana).startsWith("Código incorrecto") &&
      (await estudiante("C21270001")) === null);

  await pulsar(ana, "registro:reenviar");
  verificar("«Reenviar código» manda otro al mismo correo",
      correos.length === correosAntes + 2 &&
      correos[correos.length - 1].to[0] === "lc21270001@tuxtla.tecnm.mx" &&
      (await pendiente(ana)).carreraId === "isc");

  desde = telegram.llamadas.length;
  await escribir(ana, ultimoCodigo());
  datos = await estudiante("C21270001");

  verificar("con el código correcto, el registro pasa al número con C",
      datos !== null && (await estudiante("21270001")) === null);
  verificar("aplica junto la carrera, el semestre y el grupo elegidos",
      datos.carreraId === "isc" && datos.semestreId === "2" &&
      datos.grupoId === "B");
  verificar("guarda el correo nuevo y conserva nombre y Telegram",
      datos.correoInstitucional === "lc21270001@tuxtla.tecnm.mx" &&
      datos.nombre === "Estudiante 21270001" && datos.telegramId === ana);
  verificar("confirma el cambio en el chat",
      ultimoTexto(desde, ana).startsWith("✅ Cambio de carrera completado") &&
      ultimoTexto(desde, ana).includes("C21270001"));
  verificar("borra el registro pendiente", (await pendiente(ana)) === null);

  console.log("\n=== Si ya tiene la C");
  correosAntes = correos.length;
  desde = telegram.llamadas.length;
  await pulsar(ana, "editar:grupo:ind:1:A");
  datos = await estudiante("C21270001");

  verificar("otro cambio de carrera se guarda sin preguntar ni código",
      datos.carreraId === "ind" && correos.length === correosAntes &&
      ultimoTexto(desde, ana).startsWith("✅ Información actualizada"));

  console.log("\n=== Número con C ocupado por otra persona");
  const beto = "7000000002";
  await sembrarEstudiante("21270002", beto);
  await sembrarEstudiante("C21270002", "7000000099");
  await pulsar(beto, "editar:grupo:ind:1:A");
  desde = telegram.llamadas.length;
  await pulsar(beto, "editar:cambiocarrera");

  verificar("no envía código y lo explica",
      correos.length === correosAntes &&
      ultimoTexto(desde, beto).includes("ya está registrado por otra persona"));
  verificar("deja sus datos como estaban",
      (await estudiante("21270002")).carreraId === "isc" &&
      (await pendiente(beto)) === null);

  console.log("\n=== Cambio de número de control (opción que ya existía)");
  const carla = "7000000003";
  await sembrarEstudiante("21270003", carla);
  await pulsar(carla, "editar:numcontrol");
  await escribir(carla, "c21270003");
  desde = telegram.llamadas.length;
  await escribir(carla, ultimoCodigo());
  datos = await estudiante("C21270003");

  verificar("sigue funcionando y conserva la carrera",
      datos !== null && datos.carreraId === "isc" &&
      datos.correoInstitucional === "lc21270003@tuxtla.tecnm.mx");
  verificar("sigue ofreciendo actualizar la carrera",
      mensajesDesde(desde, carla).pop().campos.reply_markup
          .includes("editar:academico"));

  global.fetch = fetchOriginal;
  const fallidas = resultados.filter(([, cumple]) => !cumple).length;
  console.log(fallidas === 0 ?
    `\nTodas las verificaciones se cumplieron (${resultados.length}).` :
    `\n${fallidas} de ${resultados.length} verificaciones fallaron.`);
  process.exitCode = fallidas === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
