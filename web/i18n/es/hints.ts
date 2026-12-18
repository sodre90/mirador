import type { Messages } from "../en/index.ts";

export const hints: Messages["hints"] = {
  voiceRecognition:
    "Lo que convierte tu voz en texto. Un servidor propio es cualquiera que hable la API de voz a texto de OpenAI (POST /audio/transcriptions): el propio OpenAI, o un servidor Whisper en esta máquina o en otra. Mirador le envía WAV de 16 kHz.",
  voiceModel:
    "El modelo de lenguaje que traduce al inglés lo que dices antes de que entre en el cuadro de mensaje, y resume las respuestas que se leen en voz alta. Un servidor propio habla la API de chat de OpenAI (POST /chat/completions); la API de un perfil es la que nombra su entorno: ANTHROPIC_BASE_URL con ANTHROPIC_API_KEY o ANTHROPIC_AUTH_TOKEN, u OPENAI_BASE_URL con OPENAI_API_KEY. Mirador la llama directamente, sin iniciar el agente del perfil.",
  voiceModelThinkingOff:
    "Para un servidor local que ejecuta un modelo que piensa antes de responder, como Gemma 4 o Qwen 3: pensar hace que una traducción tarde mucho más y puede agotar la respuesta. Mirador envía chat_template_kwargs con enable_thinking en false, que servidores como mlx_lm, vLLM y llama.cpp entienden. Déjalo desactivado para la API de OpenAI.",
  voiceEngineVoiceModel:
    "El modelo de voz traduce al inglés lo que dices y, más adelante, resume las respuestas que se leen en voz alta. Los más grandes traducen mejor y necesitan más memoria: Mirador ofrece los que, una vez cargados, ocupan como máximo la mitad de la memoria de este Mac. Sin uno, lo que dices entra en el cuadro de mensaje en el idioma en que lo dijiste, salvo que abajo se haya definido otro modelo de voz.",
  thisMacModel:
    "Los modelos de Mirador para este servicio. Mejor, bueno y aceptable indican cómo le fue a cada uno en la comparación de Mirador en un Mac; el que aún no está en este Mac se descarga con el botón que tiene al lado. Mirador ofrece los que, una vez cargados, ocupan como máximo la mitad de la memoria de este Mac.",
  voiceEngineIdle:
    "Un modelo cargado ocupa memoria, un modelo de voz hasta 15 GB, así que cada uno se libera de la memoria si no se usa durante este tiempo. Volver a cargarlo hace que el siguiente dictado tenga que esperar.",
  voiceEngineLoaded: (minutes) =>
    `Cargado, así que responde al instante. Se libera de la memoria tras ${minutes} ${minutes === 1 ? "minuto" : "minutos"} sin usarse; se ajusta en Modelos en este Mac.`,
  voiceEngineUnloaded: "Ahora no ocupa memoria. Se carga la próxima vez que haga falta, normalmente en 5 a 15 segundos.",
  voiceEngineDownloadWaits: "Hay otra descarga en curso. Esta podrá empezar cuando termine.",
  voiceEngineRemoveWaits: "Hay una descarga en curso. Quitar podrá empezar cuando termine.",
  spokenVoiceKept: "Kokoro viene con la voz de este Mac para las respuestas en inglés, y solo se va con Quitar todo.",
  removeVoiceEngineArmed: "Haz clic de nuevo para eliminar de este Mac el motor de voz y sus modelos. Al configurarlo otra vez, se descargan de nuevo.",
  removeVoiceEngineModelArmed: "Haz clic de nuevo para eliminar este modelo de este Mac. Si lo eliges otra vez, se descarga de nuevo.",
  voiceModelProfile: "Mirador llama a la API de este perfil con sus claves. Su agente no se inicia.",
  voiceAddress: "La dirección de la API hasta su versión incluida, como en https://api.openai.com/v1. Mirador agrega la ruta de cada llamada.",
  voiceLanguage:
    "El idioma en que hablas. Indicarlo ayuda en grabaciones cortas, donde distinguir idiomas solo por el sonido suele fallar; el motor de este Mac sigue oyendo el inglés como inglés. Con cualquier idioma, decide el servidor de voz, y el modelo de voz traduce todo lo que no esté en inglés.",
  translateToEnglish: "Lo que dices entra en el cuadro de mensaje en inglés, con lo que dijiste debajo, para que lo compruebes antes de enviar.",
  translateNeedsVoiceModel: "Traducir necesita un modelo de voz. Elige uno abajo.",
  replyVoice:
    "Lo que lee las respuestas en voz alta, una vez que el modelo de voz resume cada una en unas pocas frases. El motor de este Mac habla en inglés con Kokoro, y en húngaro con OmniVoice, una descarga aparte cuya licencia solo permite uso no comercial. Un servidor propio habla la API de texto a voz de OpenAI (POST /audio/speech) con una de sus voces. Tras un mensaje que dictaste, su respuesta se lee al terminar el turno, en el navegador en el que dictaste.",
  replyLanguage: "El idioma en que se leen las respuestas. El modelo de voz las resume en él, sea cual sea el idioma en que escribió el agente.",
  replyVoiceName: "Una de las voces del servidor, como alloy es una de las de OpenAI.",
  readAloud: "Lee en voz alta un breve resumen de esta respuesta.",
  stopReadingAloud: "Deja de leer en voz alta esta respuesta.",
  copyReply: "Copia la respuesta de este turno como texto con formato, sin las herramientas que usó.",
  copyReplyAsMarkdown: "Copia la respuesta de este turno como Markdown, sin las herramientas que usó.",
  copyLastMessage: "Copia solo el último mensaje del agente en este turno, como texto con formato.",
  copyLastMessageAsMarkdown: "Copia solo el último mensaje del agente en este turno, como Markdown.",
  keepTalking:
    "Cuando la respuesta a lo que dictaste se ha leído en voz alta, el micrófono se abre de nuevo y lo que digas a continuación se envía de inmediato. Decir “stop” o “thanks”, o pulsar Esc, lo termina. Una pregunta que el agente haga mientras tanto se lee en voz alta para que respondas con la voz; di “help” para oír lo que puedes decir.",
  sendMessage: "Envía el mensaje. Shift+Enter empieza una línea nueva, / muestra los comandos del agente, @ completa una ruta y ! ejecuta un comando de shell.",
  sendRightAway: "Envía lo que dijiste en cuanto es texto, en lugar de dejarlo en el cuadro de mensaje para que lo compruebes antes.",
  dictate:
    "Habla en lugar de escribir. Toca para empezar y se detiene cuando haces una pausa o tocas de nuevo; o mantenlo pulsado mientras hablas. Lo que dijiste entra donde está el cursor.",
  dictateOff: "Para dictar hace falta el reconocimiento de voz. Puedes activarlo en Configuración → Voz.",
  yolo:
    "Aprueba todo sin preguntar.\n\nCuando el agente pide permiso para ejecutar una herramienta, el host responde de inmediato con la opción “allow” del propio agente en lugar de mostrarte una tarjeta. Al activarlo también se aprueba una solicitud que ya estaba esperando. Las solicitudes que no ofrecen una opción de permitir siguen preguntándote.\n\nEsto es independiente del Modo del agente: las herramientas que el Modo ya permite nunca preguntan. Se guarda por conversación.",
  conversationSettings:
    "Perfil, agente, modelo y el resto de la configuración de esta conversación.\n\nEl perfil solo les da sus valores iniciales: cambiarlos aquí no modifica el perfil.",
  yoloOn: "YOLO está activado: las llamadas a herramientas del agente se aprueban sin preguntar. Desactívalo en la configuración de esta conversación.",
  profile:
    "El perfil (variables de entorno y comando previo al inicio) con el que se ejecuta el agente.\n\nCada perfil ejecuta su propio proceso de agente. Cambiar cierra esta sesión en el proceso actual y la reanuda en el nuevo, así que el agente conserva toda la conversación, salvo que el nuevo perfil guarde las sesiones del agente en otra carpeta. El modelo vuelve al predeterminado del nuevo perfil.\n\nSi cambias mientras el agente trabaja, se detiene su turno, se mueve la sesión y se le pide al agente que continúe donde se quedó; los mensajes que pusiste en cola salen después.\n\nUn perfil que guarda las sesiones del agente en otra carpeta inicia una sesión nueva, igual que un perfil de otro agente (pi continúa en la misma sesión incluso con otro PI_CODING_AGENT_DIR). Una vez empezada la conversación, el agente no puede continuar la sesión anterior, así que recibe la conversación hasta ahora como texto con el siguiente mensaje, y el turno que el cambio detuvo vuelve a salir. Un chat lateral y una conversación que trabaja para una sala se quedan en su agente.",
  questions:
    "Qué pasa cuando el agente te pregunta algo en el lienzo.\n\nEl agente espera: la llamada ask del agente queda abierta hasta que pulses Enviar, y tu respuesta vuelve como su resultado, en mitad del turno.\n\nMi respuesta se envía como el siguiente mensaje: la llamada ask termina de inmediato, el agente acaba su turno y tu respuesta se envía después como tu siguiente mensaje. Útil para preguntas en las que quieres pensar.",
  pluginTextSetting: "Escribe $NOMBRE para usar una variable del entorno de este perfil, p. ej. $LLM_GATEWAY_KEY.",
  conversationPluginSetting:
    "Solo para esta conversación. “Del perfil” sigue lo que el perfil define en Perfiles. Lo elegido en “Solo esta conversación” se mantiene hasta que cambies de perfil o pulses ×.",
  conversationPluginSwitch:
    "Solo para esta conversación. Elegir lo que el perfil define en Perfiles vuelve a seguir al perfil. Otra opción se mantiene hasta que cambies de perfil o pulses ×.",
  configOption:
    "El agente ofrece este ajuste para la sesión. Cambiarlo envía el nuevo valor al agente (ACP session/set_config_option), que lo aplica a esta conversación.",
  dismissNewerVersion: "Lo oculta hasta que haya algo aún más nuevo. Configuración › Acerca de lo sigue mostrando.",
  pullToUpdate: "Trae los nuevos commits a este checkout, solo fast-forward, para que tus propios commits y tu trabajo sin commit queden como están. Después el host se reinicia para ejecutarlos; los turnos en curso continúan después.",
  restartHost:
    "Reinicia el host ahí mismo, para que ejecute su código tal como está ahora. Los agentes que trabajan se detienen y luego continúan donde se quedaron; los mensajes en cola se conservan. Las terminales vuelven como shells nuevos bajo la salida que tenían. Las páginas abiertas se recargan solas.",
  stop:
    "Pide al agente que detenga su turno. Si no se ha detenido pasados unos segundos, este botón pasa a ser Forzar detención, que termina el proceso del agente; las demás conversaciones del mismo perfil continúan donde se quedaron.",
  stopEndsCommands: (commands: string[]) =>
    `Pide al agente que detenga su turno, lo que también termina ${commands.length === 1 ? "el comando que ejecuta" : "los comandos que ejecuta"}:\n${commands.join("\n")}\n\nEste agente no recibe tus mensajes mientras trabaja. Detener vuelve a preguntar antes.`,
  stopEndsCommandsArmed: (commands: string[]) =>
    `Haz clic de nuevo o pulsa Enter para detener al agente y terminar ${commands.length === 1 ? "el comando que ejecuta" : "los comandos que ejecuta"}:\n${commands.join("\n")}\n\nEsc lo deja seguir.`,
  promptTemplates: "Mensajes que envías a menudo, con los valores que rellenas cada vez. En Configuración se agregan, cambian y eliminan.",
  deleteTemplateArmed: "Haz clic de nuevo para eliminar esta plantilla. Las predeterminadas eliminadas aquí no vuelven.",
  findAddress:
    "Pregunta en qué dirección llegan otros dispositivos a Mirador: el nombre de esta máquina en su tailnet y las direcciones que los dispositivos ya han usado. Cada una se comprueba antes de ofrecerla: tiene que responder como este Mirador, en su propio puerto y en el puerto de las bibliotecas del lienzo. El host usa la dirección que elijas desde su próximo inicio.",
  exposeOnTailscale:
    "Ejecuta tailscale serve para los dos puertos de Mirador, reflejados, de modo que la tailnet llegue a Mirador por HTTPS en https://<esta máquina en la tailnet>:<su puerto> y a las bibliotecas del lienzo en el mismo nombre con el puerto del lienzo. No se cambia nada más en la tailnet; el host usa las direcciones desde su próximo inicio.",
  address:
    "Dónde abren Mirador otros dispositivos: http://127.0.0.1:4600 solo en esta máquina, o una dirección a la que un proxy lo reenvía, como https://macbook.example.ts.net:4600. El puerto es el propio de Mirador, 4600 salvo que el host se haya iniciado con otro.",
  canvasAddress:
    "De dónde carga una página del lienzo D3, Mermaid y three. Mirador las sirve en un puerto propio (4601), un origen distinto del de la aplicación, para que una página escrita por un agente no pueda llegar al almacenamiento de este Mirador. Un proxy también tiene que reenviar ese puerto: https://macbook.example.ts.net:4601.",
  reachRoute:
    "Los navegadores y otros equipos llegan a Mirador de una sola manera a la vez. Elegir una opción solo la muestra; Guardar la aplica y retira la otra, así que aquí no queda definido nada que el host no use. El host lo lee desde su próximo inicio. Una dirección en la que se pueda llegar a él tiene que darla un proxy, como tailscale serve, o el host sirve HTTPS en la red él mismo con un certificado que genera.",
  proxyElsewhere:
    "Para un proxy como Nginx Proxy Manager en otra máquina de tu red, que no puede llegar a los puertos de esta máquina. Al guardar la dirección, Mirador también sirve HTTPS en la red, y el proxy reenvía a esos puertos.",
  networkReachability:
    "Mirador sirve HTTPS él mismo en este puerto, con una autoridad de certificación que genera, así que los dispositivos de la misma red no necesitan proxy ni dirección. Cada navegador avisa una vez del certificado (o confía en él para siempre cuando instala mirador-ca.pem).",
  useThisNetwork:
    "Permite que los dispositivos de la misma red lleguen a este Mirador por HTTPS, como Esta red en Conexión. El host lo usa desde su próximo inicio.",
  inviteDevice:
    "Genera un código de un solo uso con el que otro navegador o aplicación se une a este Mirador, durante 15 minutos. Un dispositivo unido puede hacer de todo aquí, incluso ejecutar comandos en las terminales.",
  inviteJoins:
    "Un teléfono u otro equipo con Mirador se une de igual a igual donde funciona: desde la mayoría de las redes, sin VPN. Un navegador se une en la dirección de esta máquina. El código QR y el enlace cambian con la elección.",
  removeMachineArmed:
    "Haz clic de nuevo para quitar esta máquina de la lista. Sigue funcionando, y este equipo permanece entre sus dispositivos hasta que lo revoques allí.",
  removeSomeoneElsesMachineArmed: "Haz clic de nuevo para quitar esta máquina de la lista. Sigues en tus salas de allí hasta que su propietario te saque de ellas.",
  removeMachineNotJoinedArmed: "Haz clic de nuevo para quitar esta máquina de la lista. Puedes agregarla de nuevo más tarde.",
  thisComputer: "Los espacios de trabajo y conversaciones de este equipo",
  manageMachines: "Agregar o quitar máquinas",
  machineColor: "Dale un color a esta máquina para distinguirla. Se guarda en este equipo.",
  machineEditor: "Elige cómo Abrir en el editor abre los archivos de esta máquina en este equipo, por SSH o con un comando propio.",
  machineColorStyle:
    "Dónde muestra su color una máquina a la que se lo diste: solo en su botón de la barra, o también como una franja en la parte superior de su vista, para ver de un vistazo en qué máquina trabajas. Dale un color a una máquina en Máquinas….",
  machines: "Otros equipos que ejecutan Mirador, como un servidor cuyos agentes siguen trabajando mientras este equipo duerme.",
  plugins: "Los plugins dan al agente herramientas propias en el lienzo, o traen aplicaciones como un editor de video o de Google Docs. Instálalos, actualízalos y configúralos aquí.",
  revokeDeviceArmed: "Haz clic de nuevo para cerrar la sesión de este dispositivo. Necesita un código de invitación nuevo para unirse otra vez.",
  officialPlugin: "Uno de los plugins oficiales de Mirador, incluido en el catálogo getmirador/mirador-plugins.",
  installOfficialPlugin: "Clona el repositorio del plugin y muestra qué parte de él se ejecuta. Nada se ejecuta hasta que aceptes.",
  addPlugin: "Clona el repositorio y muestra qué parte de él se ejecuta: su comando de build y el código del host. Nada se ejecuta hasta que aceptes.",
  agreeToPlugin:
    "Ejecuta el comando de build y luego coloca el plugin en la carpeta de plugins de Mirador. Mirador lo carga, con su código del host, desde su próximo inicio.",
  checkForUpdates: "Busca ahora una versión más nueva de Mirador, en lugar de esperar a la próxima búsqueda automática, que llega cada 6 horas.",
  checkPluginUpdates:
    "Busca una versión más nueva del plugin o, si sigue una rama, los commits nuevos de la rama. Nada cambia hasta que actualices.",
  pluginUpdatesWaiting:
    "Plugins de repositorios git con una versión más reciente o commits nuevos. Mirador revisa al iniciarse y cada 6 horas. Solo instala algo por sí solo si Actualizaciones de plugins lo indica; si no, actualízalos en Configuración › Plugins.",
  pluginUpdateMode:
    "Preguntarme: cada actualización espera tu aprobación. Con las actualizaciones de Mirador: los plugins que se actualizan solos reciben sus versiones nuevas cuando se actualiza Mirador o, si Mirador se ejecuta desde un checkout de git, con un commit nuevo. En cada reinicio: las reciben cada vez que Mirador se inicia. Mirador descarga una versión nueva en cuanto la encuentra y ejecuta su build en ese momento. Una actualización sigue esperando tu aprobación si su plugin.json nombra otro comando de build u otros archivos de módulos del host, o si no viene del repositorio oficial; no se compara lo que contienen esos archivos.",
  pluginUpdatesByItself:
    "Instala las versiones nuevas de este plugin sin preguntar, en el momento que indique Actualizaciones de plugins. Activado de forma predeterminada en los plugins oficiales.",
  undoPluginUpdate:
    "Restaura la versión que esta actualización reemplazó a partir del próximo reinicio. Después, esta versión ya no se instala sola, pero puedes seguir actualizando a ella manualmente.",
  updateAllPlugins: "Clona la versión más nueva o los commits nuevos de cada plugin y muestra qué parte de cada uno se ejecuta, y luego pregunta una sola vez por todos.",
  updatePlugin:
    "Clona la versión indicada, o la rama tal como está ahora, y muestra qué parte se ejecuta. Cuando aceptas, hace el build y solo entonces reemplaza el plugin, así que una actualización fallida lo deja como estaba.",
  rollBackPlugin:
    "Clona la versión que la lista de plugins oficiales indica en lugar de la retirada y muestra qué parte se ejecuta. Cuando aceptas, hace el build y solo entonces reemplaza el plugin, a partir del próximo reinicio.",
  removePluginArmed: "Haz clic de nuevo para quitar este plugin. Mirador deja de cargarlo desde su próximo inicio.",
  unlinkPluginArmed: "Haz clic de nuevo para quitar el enlace. La carpeta a la que apunta se queda como está.",
  copyOnSelect:
    "El texto que seleccionas en una terminal, arrastrando o con doble o triple clic, va al portapapeles de inmediato, como en iTerm2 y en las terminales de Linux.",
  terminalLink: (click) => `${click} para abrir el enlace en tu navegador.`,
  terminalPreset: "Colores integrados para las terminales: fondo, primer plano y paleta ANSI.",
  terminalFontSize: "Tamaño de fuente en las divisiones y pestañas de terminal (de 11 a 24 px). ⌘+ y ⌘− lo cambian paso a paso cuando una terminal tiene el foco.",
  terminalFontFamily:
    "Cualquier fuente instalada en esta máquina, por su nombre, p. ej. JetBrains Mono. Las terminales y la línea de estado cambian a ella de inmediato, con las fuentes habituales como respaldo. Vacío, o con una fuente que esta máquina no tiene, se muestra la fuente habitual.",
  terminalLineHeight: "Altura de una línea de terminal, como múltiplo del tamaño de fuente.",
  terminalLetterSpacing: "Espacio adicional entre los caracteres de la terminal, en píxeles.",
  terminalCursorStyle: "La forma del cursor de la terminal.",
  terminalCursorBlink: "Si el cursor de la terminal parpadea.",
  terminalFontWeightBold: "Qué tan gruesa es la negrita en las terminales.",
  terminalScrollback: "Cuántas líneas conserva una terminal después de salir por la parte superior.",
  connectedDevicesInSidebar:
    "Mientras hay dispositivos conectados, una línea al final de la barra lateral indica cuántos; haz clic para ver cuáles. Se recuerda en este navegador.",
  connectedDevices: (names) => `Conectados ahora: ${names.join(", ")}. Haz clic para ver todos los dispositivos en Configuración → Dispositivos.`,
  pageLibrariesSetting:
    "De dónde carga D3, Mermaid y three.js una página que copias o guardas desde el lienzo. El lienzo las sirve él mismo, pero una página fuera de Mirador no puede llegar a ellas. three.js siempre viene de la CDN.",
  editsInCanvasSetting:
    "Activado, una edición que el agente espera que permitas ocupa el lienzo, con un selector Unificada / Dividida y los números de línea del archivo, y el chat conserva una tarjeta pequeña. Desactivado, la tarjeta del chat muestra el diff y el lienzo se queda como está.",
  askPageBefore:
    "El agente mostró esta página justo antes de preguntar, en el mismo turno. Se queda sobre la pregunta para que puedas leer ambas; también está en el Historial por sí sola.",
  canvasToggle: "Oculta o muestra el panel del lienzo. Los dibujos y las preguntas siguen llegando mientras está oculto y se quedan en el Historial.",
  runCommand:
    "Ejecuta el comando que sigue a ! en la carpeta de este espacio de trabajo, con tu shell de inicio de sesión, sin entrada. Su salida se muestra aquí y va al agente con tu siguiente mensaje, como con ! en Claude Code. Para programas interactivos, usa la terminal.",
  undoFiles:
    "Devuelve los archivos de este espacio de trabajo a como estaban antes de que empezara este turno: lo que el turno cambió se restaura, lo que creó se elimina. Mirador los guardó porque este espacio de trabajo es un repositorio git; tus propios commits, ramas e historial no se tocan.\n\nLa conversación se queda como está. Al agente se le avisa con tu siguiente mensaje de que los archivos ya no reflejan ese turno.",
  undoFilesConfirm:
    "Escribe los archivos del espacio de trabajo de vuelta a como estaban cuando empezó el turno. Lo que el turno y todo lo posterior hicieron a los archivos se pierde; la conversación conserva su registro. Los archivos que cambiaron commits desde entonces, como los de un pull, se quedan como en el commit. Usa la terminal si quieres los archivos como están ahora.",
  rewind:
    "Devuelve la conversación y los archivos de este espacio de trabajo a como estaban antes de que empezara este turno: el turno y todos los posteriores salen de la conversación, y el agente sigue en una sesión que solo contiene lo anterior a ellos.\n\nLos turnos que salen no se vuelven a ofrecer, ni en la línea de tiempo ni en ningún otro sitio. El archivo de sesión del propio agente se queda en el disco, donde su propia función de reanudar (--resume de Claude Code, /resume de pi) todavía puede alcanzarlo. Tus commits, ramas e historial no se tocan.",
  rewindConfirm:
    "La conversación pierde este turno y todos los posteriores, y con ellos el historial propio del agente; los archivos vuelven a como estaban cuando empezó, salvo que los conserves como están. Los archivos que cambiaron commits desde entonces, como los de un pull, se quedan como en el commit. Ninguna de las dos cosas se recupera desde aquí.",
  revertFiles:
    "Enumera los archivos detrás de las cifras de arriba: los creados desde entonces, que se eliminan; los que vuelven a como estaban cuando empezó este turno; y los que cambiaron commits desde entonces, que se quedan como están.",
  rewindPutFilesBack:
    "Activado: los archivos vuelven a como estaban cuando empezó este turno, salvo los que cambiaron commits desde entonces. Desactivado: solo vuelve la conversación, y cada archivo se queda como está ahora, con lo que le hicieron los turnos que salen. Al agente no se le avisa; encuentra los archivos como están.",
  commandDelivery: "Los comandos que ejecutas con ! van al agente con tu siguiente mensaje, en las etiquetas que Claude Code usa para sus propios comandos !.",
  commandOutputsAttached: "Estas salidas de comandos que ejecutaste con ! van delante de tu siguiente mensaje al agente. ✕ las deja fuera.",
  terminalToggle:
    "Oculta o muestra las terminales de esta conversación, que se ejecutan en la carpeta de su espacio de trabajo. Sus shells siguen funcionando mientras el panel está oculto o se muestra otra conversación, y al recargar la página se vuelve a conectar a ellos.",
  terminalHide: "Oculta las terminales. Sus shells siguen funcionando; vuelve a mostrarlas desde el encabezado de la conversación o la paleta.",
  terminalNewTab:
    "Abre un shell en una pestaña nueva de las terminales de esta conversación, en la carpeta de su espacio de trabajo. Todas las ventanas muestran las mismas pestañas para esta conversación.",
  terminalNewTabWithShell: "Abre una nueva pestaña de terminal con otro shell encontrado en este equipo, sin cambiar Configuración.",
  terminalShell: "El shell que inician las nuevas pestañas de terminal en este equipo. Las pestañas abiertas conservan el suyo.",
  terminalSplit: "Abre otro shell junto al que tiene el foco, en la misma pestaña (hasta 4).",
  terminalSplitDown: "Abre otro shell debajo del que tiene el foco, en la misma pestaña (hasta 4).",
  terminalFindWholeWord: "Palabra completa: solo donde el texto aparece por sí solo, no dentro de una palabra más larga.",
  terminalFindRegex: "Usar expresión regular: el texto es una expresión regular de JavaScript, como error|warn.",
  terminalShowAll: "Vuelve a mostrar las otras terminales de esta pestaña; esta dejó de llenar la pestaña.",
  terminalCloseBusy: (command) =>
    `En esta terminal se ejecuta: ${command}. Haz clic de nuevo, o pulsa Enter o ⌘W, para terminarlo y cerrar la terminal; Esc lo conserva.`,
  terminalCloseTab:
    "Cierra esta pestaña y termina sus shells. Un clic con el botón central en la pestaña también la cierra, preguntando antes si se ejecuta un comando en ella.",
  terminalCloseTabBusy: (command) =>
    `En esta pestaña se ejecuta: ${command}. Haz clic de nuevo, haz clic de nuevo con el botón central en la pestaña, o pulsa Enter, para terminarlo y cerrar la pestaña; Esc lo conserva.`,
  terminalCloseTabArmed: "Haz clic de nuevo para terminar los shells de esta pestaña y lo que estén ejecutando.",
  terminalCloseSplit: "Termina este shell y cierra su división.",
  terminalCloseSplitArmed: "Haz clic de nuevo para terminar este shell y lo que esté ejecutando.",
  subagentsRunning:
    "Subagentes que el agente inició y que siguen trabajando, también enumerados sobre el cuadro de mensaje; haz clic para abrir el primero. Uno iniciado en segundo plano cuenta hasta que termina el turno que lo inició, ya que nada avisa de cuándo acabó antes.",
  find: "Busca texto en cualquier parte de esta conversación: en entradas anteriores que aún no se han cargado y en tarjetas contraídas, que se expanden donde se encuentra.",
  findInRoom: "Busca texto en cualquier parte de esta sala, incluidos sus hilos, que se abren donde se encuentra.",
  fork: "Copia esta conversación en una nueva con el mismo perfil y deja esta como está. Un turno en curso aquí sigue; la copia tiene lo que el agente ha guardado de él hasta ahora. Disponible cuando el agente ya ha trabajado en un mensaje aquí.",
  forkThroughTurn: "Copia esta conversación, hasta este turno y su respuesta, en una nueva con el mismo perfil, con lo que el lienzo mostraba hasta entonces, y deja esta como está. La copia trabaja con los mismos archivos, tal como están ahora.",
  forkFromSummary:
    "El agente del fork primero resume la conversación con /compact, así el fork empieza pequeño y cada mensaje cuesta menos. Haz el fork justo después del último turno de la original, mientras su caché del prompt sigue caliente, y el resumen costará poco.",
  forkCannotSummarize: "Este agente no ofrece /compact, así que no puede empezar un fork desde un resumen.",
  forkOrigin: "Abre la conversación de la que se hizo este fork",
  forkOriginDeleted: "La conversación de la que se hizo este fork, eliminada desde entonces",
  findOlder: "Coincidencia anterior, más arriba (Enter)",
  findNewer: "Coincidencia siguiente, más abajo (Shift+Enter)",
  findMatchCase: "Distinguir mayúsculas y minúsculas: las letras mayúsculas y minúsculas cuentan como distintas.",
  runningSubagent: "Un subagente trabajando. Haz clic para abrir su tarjeta en la conversación y ver lo que ha hecho hasta ahora.",
  approvalWaiting: "El agente, o uno de sus subagentes, espera tu aprobación más arriba en la conversación. Haz clic para ir allí.",
  roomAllowForTask: "Permite esta solicitud y deja pasar por sí solas las solicitudes del agente del mismo tipo dentro del espacio de trabajo, o el mismo comando, hasta que termine su turno.",
  jumpToLatest: "Ir al final de la conversación y seguir desde allí lo que llegue.",
  subagentTokens: (read, written, fresh) =>
    `Tokens de entrada: ${read} leídos de la caché, ${written} escritos en ella, ${fresh} nuevos. Contados a partir de la transcripción del subagente de Claude Code.`,
  inTerminal:
    "Esta sesión de Claude Code también se ejecuta en una terminal. El host lo ve en el registro de sesiones de Claude Code (<config dir>/sessions/<pid>.json) y muestra lo que hace la terminal.",
  launch:
    "El perfil con el que empiezan las conversaciones nuevas de este espacio de trabajo, y con él su agente. Se recuerda por espacio de trabajo. Las conversaciones existentes conservan el perfil con el que se ejecutan hasta que las muevas.",
  setUpProfile:
    "Toda conversación se ejecuta con un perfil. Configura el primero en el panel principal; sin nada más definido, ejecuta el agente tal como está configurado en esta máquina.",
  sessionProfile: "Elige de qué perfil mostrar y continuar las sesiones, o Todos los perfiles para buscar en todos los agentes.",
  sessionSearch:
    "Busca sesiones de este directorio por lo que se dijo en ellas, por antiguas que sean. La búsqueda lee los registros propios del agente de cada sesión de aquí, así que encuentra sesiones que la lista no muestra.",
  sessionInWorktree: "Se inició en un worktree de este espacio de trabajo. Al continuarla o hacer un fork, se abre en un nuevo worktree propio.",
  profiles:
    "Configuraciones con nombre para un agente: variables de entorno y un comando previo al inicio, aplicados al proceso del agente que inicia el perfil. Toda conversación se ejecuta con uno.",
  shellOutputStyle:
    "Cómo se muestra en una conversación cada comando de shell que ejecuta el agente hasta que lo abres o lo cierras: su comando con la salida a un clic, la salida abierta solo si el comando falló, una línea con el comando también a un clic, o todo abierto. Los comandos que ejecutas con ! siempre muestran su salida.",
  shellLook:
    "Los colores de los bloques de shell en una conversación: los comandos del agente, los tuyos y los comandos que esperan tu aprobación. Seguir el tema coincide con el resto de la aplicación; Personalizado usa los colores de fondo, texto y prompt que elijas.",
  shellFont: "Cualquier fuente instalada en esta máquina, por su nombre, p. ej. JetBrains Mono. Vacío, o con una fuente que esta máquina no tiene, se muestra la fuente monoespaciada de la aplicación.",
  shellFontSize: "El tamaño del texto de los bloques de shell, respecto al tamaño del texto de la aplicación.",
  timestamps: "Desactivado: la hora se muestra junto al nombre de cada autor, y en una línea posterior mientras la señalas.\nActivado: cada línea muestra su hora.",
  codeWrap: "Desactivado: las líneas largas de un bloque de código se desplazan horizontalmente.\nActivado: se ajustan al ancho disponible. Copiar, y copiar una selección, siguen tomando cada línea tal como está escrita.",
  pulses:
    "Los puntos de las conversaciones que trabajan, y de las que esperan un trabajo, pulsan. En Linux cambian varias veces por segundo, ya que cada cambio hace que la ventana se vuelva a dibujar.\nDesactivado: se quedan quietos. También se quedan quietos cuando tu sistema pide menos movimiento.",
  textSize: "Tamaño del texto en toda la aplicación: 50 %, 70 %, 100 %, 140 % o 200 %. ⌘+ y ⌘− lo cambian paso a paso, ⌘0 lo restablece; en una página del lienzo solo cambian el lienzo.",
  canvasTextSize: "Tamaño del texto de las páginas y preguntas que los agentes muestran en el lienzo: el mismo que el de la aplicación o uno propio. Con una página o pregunta del lienzo enfocada, ⌘+ y ⌘− lo cambian paso a paso y ⌘0 lo devuelve al de la aplicación.",
  theme: "Claro, oscuro, o igual que el ajuste del sistema.",
  waitingStyle:
    "Cómo marca la barra lateral una conversación cuyo agente te espera: por una aprobación o una respuesta (Esperándote), o porque su turno terminó mientras mirabas otra cosa (Listo, o Falló tras un error).\n\nEtiqueta y número: una etiqueta en la fila y un número en su espacio de trabajo. Solo punto: un punto de color y un título en negrita. Etiquetas y lista arriba: además enumera todas las conversaciones en espera sobre los espacios de trabajo.",
  conversationOrder: "Elige cómo se ordenan las conversaciones de cada espacio de trabajo y en qué sentido. Las favoritas se quedan arriba.",
  addFavourite: "Añadir a favoritas: se queda arriba en su espacio de trabajo, sea cual sea el orden.",
  removeFavourite: "Quitar de favoritas: vuelve a su lugar en el orden.",
  waitingCount: "Conversaciones de este espacio de trabajo que te esperan.",
  workspaceColor: "Dale un color a este espacio de trabajo para distinguirlo en la barra lateral. Todas las ventanas lo muestran.",
  workspaceColorStyle:
    "Cómo muestra su color un espacio de trabajo al que se lo diste: en toda su tarjeta, solo en su encabezado, o como una franja en su borde sobre un tono más suave. Haz clic en las iniciales o el icono de un espacio de trabajo para darle un color.",
  newConversation: "Inicia una conversación en este espacio de trabajo, con el perfil elegido en esta tarjeta.",
  continueSession: "Continúa una sesión que se inició en una terminal, como una conversación en este espacio de trabajo.",
  whereConversationsWork: "Elige si las conversaciones nuevas trabajan en la carpeta del proyecto o cada una en su propio worktree de git.",
  workspacePlugins: "Elige qué plugins se usan en este espacio de trabajo: sus pestañas, herramientas del agente, aplicaciones y comandos slash.",
  workspaceSandbox: "Elige si los agentes de este espacio de trabajo se ejecutan en un sandbox, aparte del resto de este equipo.",
  applySandboxFoldersNow: "Detiene los turnos en curso en el sandbox y lo reinicia ahora con sus carpetas. Los agentes conservan su contexto.",
  removeWorkspace:
    "Quita este espacio de trabajo. Se van con él sus conversaciones y sus worktrees en la carpeta de datos de Mirador, pero el directorio del proyecto se conserva. Un segundo clic lo confirma.",
  addWorkspace: "Agrega un directorio de proyecto. Sus conversaciones se ejecutan con él como directorio de trabajo.",
  hideSidebar: "Oculta la barra lateral para dar todo el ancho a la conversación, el lienzo y la terminal. Este navegador lo recuerda.",
  showSidebar: "Vuelve a mostrar la barra lateral con los espacios de trabajo y las conversaciones.",
  addWorkspaceGroup: "Agrega un grupo: un encabezado que se contrae, para reunir espacios de trabajo, p. ej. por cliente, con un grupo por proyecto dentro. Arrastra un espacio de trabajo o un grupo por su encabezado a un grupo, y ordena espacios de trabajo y grupos como quieras.",
  addWorkspaceGroupInside: "Agrega un grupo dentro de este, p. ej. el de un proyecto dentro del de su cliente.",
  foldWorkspace: "Contrae este espacio de trabajo hasta su encabezado. Abrir una de sus conversaciones lo expande.",
  unfoldWorkspace: "Vuelve a mostrar las conversaciones de este espacio de trabajo.",
  olderConversations: (after) =>
    `Conversaciones en las que nadie escribe desde hace ${after}; Configuración fija cuánto tiempo. Las favoritas, las que te esperan, las que tienen un recordatorio y las que siguen trabajando se quedan en la lista. Escribir en una la trae de vuelta.`,
  moreConversations: (atMost) =>
    `Más conversaciones de este espacio de trabajo: su lista muestra las ${atMost} con actividad más reciente; Configuración fija cuántas. Las favoritas, las que te esperan, las que tienen un recordatorio y las que siguen trabajando siempre se quedan en la lista. Escribir en una la trae de vuelta.`,
  workspaceGroupCount: "Espacios de trabajo de este grupo, también los de los grupos que contiene.",
  waitingInGroup: "Conversaciones de los espacios de trabajo de este grupo que te esperan, también las de los grupos que contiene.",
  waitingAbove: "Conversaciones que te esperan, fuera de la vista arriba. Haz clic para mostrar la más cercana.",
  waitingBelow: "Conversaciones que te esperan, fuera de la vista abajo. Haz clic para mostrar la más cercana.",
  renameWorkspaceGroup: "Renombra este grupo.",
  deleteWorkspaceGroup: "Elimina este grupo. Sus espacios de trabajo y grupos se quedan donde está.",
  deleteWorkspaceGroupArmed: "Haz clic de nuevo para eliminar este grupo. Sus espacios de trabajo y grupos se quedan donde está.",
  removeWorkspaceArmed:
    "Haz clic de nuevo para quitar este espacio de trabajo y sus conversaciones de la aplicación. Sus worktrees en la carpeta de datos de Mirador también se eliminan, pero el directorio del proyecto se conserva. Si un worktree tiene archivos sin commitear, se pregunta antes.",
  deleteConversation:
    "Elimina de la aplicación esta conversación, su línea de tiempo y su historial del lienzo. Los archivos de sesión del propio agente se quedan en el disco. Su propio worktree también se elimina; si tiene archivos sin commit, pregunta antes.",
  deleteConversationArmed: "Haz clic de nuevo para eliminar esta conversación. Los archivos de sesión del propio agente se quedan en el disco.",
  deleteOlder:
    "Elimina todas las conversaciones de Anteriores, como × elimina una: sus líneas de tiempo y su historial del lienzo salen de la aplicación, y los archivos de sesión del propio agente se quedan en el disco. Primero las enumera para que confirmes. Sus propios worktrees también se eliminan; si alguno tiene archivos sin commit, pregunta ahí.",
  deleteFold:
    "Elimina todas las conversaciones de este grupo, como × elimina una: sus líneas de tiempo y su historial del lienzo salen de la aplicación, y los archivos de sesión del propio agente se quedan en el disco. Primero las enumera para que confirmes. Sus propios worktrees también se eliminan; si alguno tiene archivos sin commit, pregunta ahí.",
  pluginFold: "Conversaciones que un plugin inició y guarda aquí, como las ejecuciones de una rutina. La que el plugin saca, la que te pregunta algo o en la que escribes pasa a la lista.",
  deleteProfileArmed: "Haz clic de nuevo para eliminar este perfil. Sus conversaciones pueden continuar con otro perfil.",
  profileColour: "Un punto de este color va delante del nombre del perfil dondequiera que aparezca, y sus conversaciones llevan un borde de este color en la barra lateral.",
  profilePrelaunch: "Opcional. Se ejecuta con tu shell y este entorno antes de que se inicie el agente. Debe terminar en menos de un minuto; inicia en segundo plano los proxies de larga duración.",
  profileTest:
    "Inicia el agente con esta configuración, sin guardarla, y enumera lo que ofrece: modelos, modos y otras opciones. Si no puede iniciarse, indica qué paso falló.",
  profileModel: "El modelo que toma una conversación cuando empieza con este perfil o se mueve a él; después lo cambia su propia cabecera.\n\nLos modelos son los que ofrece el agente: Mirador se los pregunta cada vez que abres el perfil. Un modelo que el agente ya no ofrece deja la conversación con el suyo, y la conversación lo dice.",
  profileMode: "El modo que toma una conversación cuando empieza con este perfil o se mueve a él; después lo cambia su propia cabecera.\n\nLos modos son los que ofrece el agente: Mirador se los pregunta cada vez que abres el perfil.",
  profileEffort: "El esfuerzo que toma una conversación cuando empieza con este perfil o se mueve a él; después lo cambia su propia cabecera.\n\nLos niveles son los que ofrece el agente: Mirador se los pregunta cada vez que abres el perfil. Una conversación cuyo modelo no ofrece el nivel conserva su propio esfuerzo.",
  profileYolo: "Aprobar todo aquello para lo que el agente pida permiso. Una conversación lo toma cuando empieza con este perfil o se mueve a él; después lo cambia su propia cabecera.",
  profileIdleCompaction: "Claude Code resume una conversación larga que lleva cerca de una hora en reposo, justo antes de que caduque su caché de prompts, para que tu siguiente mensaje cueste menos. Las conversaciones lo toman cuando empiezan o se vuelven a abrir.",
  profileKeepCacheWarm: "Claude Code usa la caché del prompt de cinco minutos, que cuesta menos escribir que la de una hora. Mientras no estás, Mirador la mantiene caliente con un mensaje corto cada pocos minutos que la conversación no muestra, hasta una hora y solo mientras cueste menos que volver a escribir la caché; después compacta una conversación larga, si la compactación en reposo está activada. Tus hooks se ejecutan con cada uno de estos mensajes. Las conversaciones lo toman cuando empiezan o se vuelven a abrir.",
  profileKeepCacheWarmOther:
    "Mientras no estás, Mirador mantiene caliente la caché del prompt con un mensaje corto cada pocos minutos que la conversación no muestra, hasta una hora y solo mientras cueste menos que volver a leer la conversación sin caché; después compacta una conversación larga cuando el agente ofrece /compact.",
  profileFreeModel:
    "Ignora el costo que estima el agente para este perfil, p. ej. cuando Claude Code habla con un servidor local gratuito: la línea de estado oculta la estimación y el uso de la sala lo cuenta como $0.00.",
  onlyProfile: "Este es tu único perfil y toda conversación necesita uno, así que se queda hasta que crees otro.",
  unsavedProfileEdits: "Cambios que aún no se han guardado. Se conservan mientras Perfiles esté abierto; Guardar los mantiene.",
  splitter: "Arrastra para cambiar el tamaño, haz doble clic para restablecerlo.",
  composerGrip:
    "Arrastra hacia arriba para hacer más alto el cuadro de mensaje, hacia abajo para hacerlo más pequeño; aun así crece con textos más largos. Todas las conversaciones de este navegador usan la misma altura. Haz doble clic para que vuelva a ajustarse al texto.",
  paneGrip:
    "Arrastra sobre otro panel para intercambiar los dos, o usa Intercambiar en la paleta. Cada conversación recuerda su propio diseño; Configuración elige con cuál empiezan las conversaciones nuevas.",
  paneGripPopOut:
    "Arrastra sobre otro panel para intercambiar los dos, o fuera de la ventana para abrir el lienzo en su propia ventana (por ejemplo en otro monitor).",
  paneFullscreen: "Hace que este panel llene el espacio de trabajo. Hacer doble clic en la barra hace lo mismo.",
  paneExitFullscreen: "Vuelve a los otros paneles. Esc hace lo mismo, salvo en una terminal, que se queda con Esc para sí misma.",
  canvasHide: "Oculta el lienzo. Los dibujos y las preguntas siguen llegando y se quedan en el Historial; vuelve a mostrarlo desde el encabezado de la conversación o la paleta.",
  canvasMoveToWindow: "Mueve el lienzo a una ventana propia, por ejemplo en otro monitor. Sigue la conversación que elijas en Mirador.",
  canvasDock: "Devuelve el lienzo a la ventana principal de Mirador.",
  settings:
    "El tema, las marcas de tiempo, el diseño con el que empiezan las conversaciones nuevas, las notificaciones del sistema y, en macOS, si corrige tu ortografía o predice palabras mientras escribes.",
  queue:
    "Los mensajes que envías mientras trabaja el agente esperan aquí.\n\nCon Claude Code, pi y Codex, un mensaje con la etiqueta “se une al turno” espera aquí solo mientras el agente ejecuta herramientas: entra en el turno en curso en cuanto terminan, así que el agente lo lee antes de su siguiente paso. Uno con la etiqueta “después del turno” espera hasta que el turno termina y luego sale como tu siguiente mensaje. Enter y ⌥Enter (Alt+Enter) envían de una manera cada uno; Configuración elige cuál. opencode no puede aceptar mensajes en un turno en curso, así que con él todos esperan.\n\nLos mensajes que esperan salen de uno en uno, cada uno cuando termina el turno anterior, también después de pulsar Detener. Arrastra un mensaje por su ⋮⋮ para cambiar el orden en que salen. Editar devuelve un mensaje al cuadro de mensaje; ↑ en un cuadro vacío hace lo mismo con el último. El host guarda la cola, así que sobrevive a una recarga de la página y a un reinicio del host.",
  usageLimit:
    "El agente se detuvo en su límite de uso. En lugar de enviar tus mensajes en cola contra el mismo muro, el host los guarda y, un minuto después de que el límite se restablezca le pide al agente que continúe donde se quedó; tus mensajes en cola salen a continuación. Lo hace por sí solo como máximo dos veces seguidas; después de eso, o cuando el mensaje no indica una hora de restablecimiento, te espera a ti.\n\nLa espera sobrevive a un reinicio del host.",
  continueAfterUsageLimit:
    "Pide al agente que continúe ahora donde se quedó, p. ej. tras cambiar a un perfil que inicia sesión en otra cuenta. Los mensajes en cola salen a continuación.",
  tryAgain: "Pide al agente que continúe donde se quedó. Todavía tiene el mensaje con el que empezó el turno fallido.",
  stopWaitingForUsageLimit: "Deja de esperar el restablecimiento: el agente no continúa por sí solo, y los mensajes que pusiste en cola salen ahora.",
  jobWait:
    "El agente dejó este trabajo en ejecución y ejecutó mirador when-done, así que no necesita consultarlo. Mirador lo comprueba de vez en cuando: un proceso cada segundo, un contenedor cada 5 segundos, un trabajo en otra máquina cada 20 segundos por ssh. Cuando termina, el mensaje va al agente como tu siguiente mensaje o, si el agente lo pidió así, solo a ti.\n\nLa espera sobrevive a un reinicio del host.",
  followJob:
    "Síguelo en una pestaña de terminal de esta conversación: lo que ejecuta, cuánto lleva ejecutándose y luego su salida a medida que llega, desde el archivo en el que escribe un proceso o desde los registros del contenedor. La pestaña indica cuándo termina el trabajo. Ctrl+C la cierra; el trabajo sigue en ejecución.",
  stopWaitingForJob: "Deja de esperar este trabajo: cuando termine, no se avisa a nadie. Sigue en ejecución.",
  planUsageAlert:
    "El agente armó esta alerta con plan_usage_alert o mirador when-usage. Cuando una lectura del límite de tu plan llega a ese porcentaje, Mirador avisa al agente una vez y la alerta desaparece. Claude Code y Codex son los agentes que informan de sus límites.\n\nLa alerta sobrevive a un reinicio del host.",
  stopPlanUsageAlert: "Quita esta alerta: no se avisa a nadie cuando el límite llegue a ese porcentaje.",
  asyncTask:
    "Claude Code mismo ejecuta esto en segundo plano, así que el agente no necesita esperarlo: un comando que inició con run_in_background, o un workflow. Claude Code avisa al agente cuando termina.\n\nLa tarea vive y muere con el proceso del agente.",
  asyncTaskOutput: "Muestra lo que la tarea ha escrito hasta ahora: el final del archivo en el que Claude Code guarda su salida, actualizado mientras esto sigue abierto. Haz clic de nuevo para ocultarlo.",
  stopAsyncTask: "Detiene esta tarea: Claude Code la termina y el agente se entera. El turno que la inició sigue en ejecución.",
  dismissAsyncTask: "Descarta esta tarea: la quita de encima del cuadro de mensaje.",
  clearFinishedAsyncTasks: "Quita todas las tareas terminadas de encima del cuadro de mensaje.",
  delegatedTask:
    "Una herramienta de un plugin, como delegate, inició esta conversación con otro perfil para trabajar en una tarea de esta. Cuando termina su primer turno, el último mensaje de su agente llega al agente de esta conversación como tu siguiente mensaje.\n\nLa respuesta sobrevive a un reinicio del host.",
  openDelegatedTask: "Abre la conversación que trabaja en esta tarea, para verla o responder a lo que pregunta.",
  stopDelegatedTask: "Detiene su turno. El agente de aquí se entera de que la tarea se detuvo, con lo que el otro agente haya dicho hasta ahora.",
  dismissDelegatedTask: "Descarta esta tarea: la quita de encima del cuadro de mensaje, y su conversación de la barra lateral. La búsqueda sigue encontrando la conversación.",
  clearFinishedDelegatedTasks: "Quita todas las tareas delegadas terminadas de encima del cuadro de mensaje.",
  delegatedFold: "Conversaciones a las que esta delegó tareas, por ejemplo con delegate. Haz clic para mostrarlas u ocultarlas debajo de ella.",
  roomDelegatedFold: "Conversaciones a las que los agentes de esta sala delegaron tareas, por ejemplo con delegate. Haz clic para mostrarlas u ocultarlas debajo de ella.",
  sideChatToggle: "Pregunta sobre esta conversación a su lado, sin interrumpirla. Salvo que la conversación, su espacio de trabajo o la configuración dejen que los chats laterales cambien archivos, el agente del chat lateral puede leer y buscar, pero no cambiar nada, donde el agente lo permite.",
  sideChatReadOnly: "Su agente puede leer y buscar, pero no cambiar archivos ni ejecutar comandos.",
  sideChatCanChange: "A este agente no se le puede limitar a leer: se le pide que no cambie archivos ni ejecute comandos, pero nada se lo impide.",
  sideChatChangesFiles: "Trabaja en el modo de su conversación y puede cambiar archivos. El agente de la conversación puede estar editando los mismos archivos ahora mismo.",
  sideChatAccess: "Un chat lateral que puede cambiar archivos trabaja en el modo de su conversación, mientras el agente de esa conversación puede estar editando los mismos archivos.",
  sideChatSwitchAccess: "Elige qué puede hacer a partir de ahora. Los próximos chats laterales de la conversación empiezan igual; los demás se quedan como están.",
  sideChatSwitchStopsTurn: "Si lo pasas a solo lectura mientras su agente trabaja, el agente se detiene.",
  sideChatNew: "Haz otra pregunta en un chat lateral nuevo. Este se queda bajo su conversación en la barra lateral.",
  sideChatClose: "Guarda el chat lateral. Sigue debajo de su conversación en la barra lateral.",
  sideChatPromote: "Lo convierte en una conversación propia, en el modo de la conversación principal, para que pueda cambiar archivos.",
  sideChatSendToMain: "Pone esta respuesta en el cuadro de mensaje de la conversación, citada, para editarla y enviarla.",
  canvasOfMainChat: "Muestra el lienzo de la propia conversación.",
  canvasOfSideChat: "Muestra el lienzo del chat lateral. Si hace una pregunta, pasa al frente por sí sola.",
  askInSideChat: "Pregunta sobre este texto junto a la conversación, sin interrumpirla.",
  quoteInReply: "Pone este texto en el cuadro de mensaje, citado.",
  delegatedWorking: "Trabajando: una tarea delegada sigue en marcha. Su respuesta llega como el siguiente mensaje de este agente.",
  claudeProgram: (installFolders) =>
    `El programa claude con el que Mirador ejecuta Claude Code, en el equipo del host. Vacío: el claude del PATH o, si no, el de estas carpetas: ${installFolders}.\n\nUn perfil puede ejecutar otro mediante CLAUDE_CODE_EXECUTABLE en su entorno.`,
  sandboxEngine:
    "Podman con krun ejecuta cada sandbox en una máquina virtual ligera propia, con su propio kernel de Linux; necesita KVM. Sin krun, Podman y Docker ejecutan cada sandbox en un contenedor propio, que comparte el kernel de Linux de este equipo; Docker, solo en modo rootless. Si no eliges ninguno, Mirador usa Podman con krun; si no puede, Podman, y si no, Docker.\n\nEl cambio se aplica cuando Mirador se reinicia.",
  keepAwake:
    "Evita que el equipo en el que se ejecuta Mirador se suspenda mientras está inactivo.\n\nMientras trabajan los agentes: hasta que termina cada turno en curso, para que los trabajos largos acaben.\n\nSiempre: mientras Mirador se ejecuta, para que tu teléfono y otros dispositivos puedan llegar a él en cualquier momento.\n\nEn macOS y Linux.",
  canvasUse:
    "Si hace falta: el agente decide según las propias instrucciones del lienzo.\n\nA menudo: los prompts de sistema de Claude Code, pi, Codex y Antigravity, y las instrucciones del lienzo para Copilot, Mistral Vibe y DeepSeek Harness, también les indican que pongan en el lienzo las explicaciones, comparaciones, planes y el resumen de un trabajo más grande, y que te pregunten allí las opciones.\n\nLas páginas cuestan más tokens que la misma respuesta como texto.",
  keepDeletedCanvas:
    "Cuando eliminas una conversación, su lienzo se conserva este tiempo. Si continúas su sesión desde Continuar una sesión…, el lienzo vuelve tal como estaba, también las revisiones y los recorridos. Después, solo vuelve lo que guarda el historial de la propia sesión: páginas, preguntas y checklists.",
  terminalCommand:
    "Claude Code muestra este comando solo en su propia terminal, así que esto lo abre allí: una pestaña de terminal de esta conversación, ejecutada por el Claude Code que usa el perfil de esta conversación. El panel es donde ocurre el comando; la respuesta del agente de arriba es solo su negativa.",
  updateAgentProgram: (program) => `Ejecuta el actualizador de ${program} en una terminal, con el entorno de un perfil que lo ejecuta.`,
  dontCareAboutUpdates: (agent) => `Las conversaciones nuevas dejan de avisarte de versiones nuevas de ${agent}. En Configuración › Host puedes volver a activarlo.`,
  updateAgent: (command) => `Ejecuta ${command} aquí, como lo haría ! en el cuadro de mensaje. Las conversaciones que inicies después usan la versión nueva.`,
  signInForSandbox:
    "Ejecuta claude setup-token en una pestaña de terminal de esta conversación. Apruébalo en el navegador con la cuenta de Claude que este perfil debe usar en los sandboxes. Mirador guarda el token que crea solo para los sandboxes, oculto en la terminal, y tu mensaje se envía de nuevo.",
  signInForSandboxDialog:
    "Ejecuta claude setup-token aquí. Apruébalo en el navegador con la cuenta de Claude que este perfil debe usar en los sandboxes. Mirador guarda el token que crea solo para los sandboxes, oculto en la terminal.",
  logIn:
    "Abre el inicio de sesión propio del agente en una pestaña de terminal de esta conversación, con su perfil, de modo que un perfil con cuenta propia inicie sesión con esa. Cuando diga que has iniciado sesión, envía tu mensaje de nuevo.",
  queuedGrip: "Arrastra para cambiar el orden en que salen los mensajes en cola: salen desde arriba.",
  queuedDelivery: "Cómo sale este mensaje: al turno en curso cuando terminan las herramientas del agente, o después de que termine el turno. Haz clic para cambiar.",
  steerMessage:
    "Agrega el mensaje al turno en curso: Claude Code lo lee de inmediato, interrumpiendo lo que está escribiendo o, mientras ejecuta herramientas, en cuanto terminan. Un subagente al que espera no retiene el mensaje: el subagente sigue en segundo plano. pi lo lee cuando termina de escribir o de ejecutar sus herramientas.",
  afterTurnMessage: "Guarda el mensaje hasta que termine el turno en curso (o pulses Detener) y luego lo envía como tu siguiente mensaje.",
  spellCheck: "Subraya las palabras mal escritas en los cuadros de mensaje. Con clic derecho en una ofrece sugerencias. En la aplicación de escritorio de macOS y Linux también activa o desactiva la revisión ortográfica en los demás campos de texto de la aplicación. Fuera de la aplicación de escritorio de Linux, tu navegador o tu sistema elige los idiomas de ortografía.",
  messageBox:
    "Se formatea al escribir convierte **negrita**, *cursiva*, ~~tachado~~, `código`, bloques de código con ```, citas con > y listas con - en formato mientras los escribes, como en Slack; ⌘B, ⌘I, ⌘⇧X y ⌘E dan formato a una selección. El agente recibe el mismo markdown en ambos casos.",
  formatBar: "Botones de formato sobre el cuadro de mensaje. Configuración › Conversaciones puede mantenerlos visibles.",
  formatBarSetting:
    "Si los botones de formato se muestran sobre el cuadro de mensaje con formato desde el principio, o solo después de hacer clic en Aa a su lado. Aa los muestra y los oculta en ambos casos.",
  formatBold: "Negrita, o escribe **texto**",
  formatItalic: "Cursiva, o escribe *texto*",
  formatStrike: "Tachado, o escribe ~~texto~~",
  formatCode: "Código, o escribe `texto`",
  formatLink: "Enlaza el texto seleccionado a una dirección, o escribe [texto](dirección)",
  formatLinkAddress: "Enter enlaza, una dirección vacía quita el enlace y Esc lo deja como estaba.",
  formatBullets: "Lista con viñetas, o empieza una línea con - y un espacio. Enter agrega un elemento; ⌘Enter (Ctrl+Enter) envía.",
  formatNumbers: "Lista numerada, o empieza una línea con 1. y un espacio. Enter agrega un elemento; ⌘Enter (Ctrl+Enter) envía.",
  formatQuote: "Cita, o empieza una línea con > y un espacio",
  formatCodeBlock: "Bloque de código, o escribe ``` al principio de una línea. Enter agrega una línea, ↓ al final sale del bloque, ⌘Enter (Ctrl+Enter) envía.",
  escStops:
    "Qué hace Esc en el cuadro de mensaje mientras el agente trabaja: detiene el turno de inmediato, lo detiene al pulsarlo por segunda vez en dos segundos, o no hace nada. El botón Detener siempre detiene al instante.",
  enterWhileBusy:
    "Qué hace Enter con un mensaje mientras el agente trabaja; ⌥Enter (Alt+Enter) hace lo otro. Con opencode, los mensajes siempre esperan a que termine el turno.",
  openFile:
    "Abre el archivo en el programa que el sistema del host usa para él, en la máquina en la que se ejecuta Mirador. Un script se abre como texto, en el programa que elige Configuración › Archivos y enlaces. Un programa no se abre. En otro equipo o en un teléfono, el archivo se muestra allí en el lienzo, y se puede descargar.",
  pushRelayChoice: "A dónde envía esta máquina las notificaciones push para tus teléfonos: al relé de Mirador, a uno propio o a ninguno.",
  pushRelayAddress: "La dirección de tu relé: a dónde envía esta máquina las notificaciones push para tus teléfonos. Los teléfonos reciben notificaciones push solo cuando se registran en esta máquina.",
  pushRelayToken: "El token que el dueño del relé creó para esta máquina. Mirador lo guarda y no lo vuelve a mostrar; déjalo vacío para conservar el que está definido.",
  machineName:
    "Cómo llaman los teléfonos a esta máquina: lo toman al conectarse, y un teléfono puede darle un nombre propio. También se une a otras máquinas como Mirador con este nombre. Vacío, usa el nombre de su equipo.",
  scriptProgram:
    "Dónde se abre, como texto, un enlace a un archivo de script en el equipo del host. El programa de su tipo podría ejecutarlo: Git for Windows ejecuta los archivos .sh, el lanzador de Python los .py.\n\nEl editor de texto del sistema: en macOS el que elegiste para texto, en Windows el Bloc de notas. Linux no tiene uno propio, así que allí xdg-open elige el programa según el tipo del script, y un script ejecutable, que ese programa podría ejecutar, no se abre.\n\nUn programa que indiques: su nombre en el PATH del host, como code o subl, o su ruta completa. Recibe la ruta del archivo. En Windows indica un .exe, como Code.exe: un .cmd o .bat se ejecutaría mediante cmd.exe, que podría tomar parte del nombre de un archivo por un comando.",
  editor:
    "El editor que usa Abrir en …, en el equipo del host. Mirador busca el lanzador de línea de comandos de cada uno (idea, code, cursor, zed, subl) en el PATH del host y donde lo deja su instalador. El primero que se encuentre sigue este orden.",
  editorCommand:
    "Un programa y sus argumentos, ejecutados sin shell. {file} se cambia por la ruta del archivo y {line} por su línea; sin {file}, la ruta va al final. Pon entre comillas la ruta de un programa que tenga espacios.",
  profilePicture:
    "Tu foto, que se muestra junto a tus mensajes. Se recorta en cuadrado y aquí se dibuja a 128 píxeles; el host la guarda: todos los navegadores y dispositivos que abren este Mirador la ven.",
  blockedImage:
    "Abre la imagen en tu navegador. Mirador no carga por sí mismo imágenes de otros sitios, para que un agente no pueda enviarles lo que leyó; Configuración → Archivos y enlaces puede cambiarlo.",
  scriptMessage:
    "Un script que el agente inició envió esto como tu siguiente mensaje, para que el agente retome cuando el script termine. Los scripts envían con mirador message.",
  miradorMessage:
    "Mirador envió esto al agente cuando terminó su turno: para seguir con un paso que anunció pero no dio, o para usar el lienzo cuando Configuración lo pide a menudo, como preguntarte con ask en lugar de en el chat.",
  pluginMessage:
    "Un plugin envió esto como tu siguiente mensaje, como Delegate con la respuesta de una tarea que el agente delegó, para que el agente retome desde ahí.",
  gitBranch: "La rama de git activa en el directorio del espacio de trabajo.",
  model: "El modelo que usa el agente, tal como se eligió en el menú Modelo de arriba.",
  compactNow: "Envía /compact, después del turno en curso si lo hay: el agente reemplaza la conversación hasta ahora por un resumen, así cada mensaje vuelve a leer menos.",
  cost: "Lo que ha costado la conversación hasta ahora, según lo informa el agente.",
  credits: "Créditos de IA que ha usado esta conversación, según los cuenta GitHub Copilot.",
  profileChip: "El perfil con el que se ejecuta el agente de esta conversación.",
  accountChip: "La cuenta en la que inició sesión el agente de esta conversación.",
  promptCache: (lifetime: string) =>
    `Tiempo que le queda a la caché del prompt: el proveedor del modelo guarda la conversación hasta aquí durante ${lifetime} tras cada solicitud, y la lee desde ahí a cerca de una décima parte del precio. Cuando se agota, el siguiente mensaje vuelve a leerse entero.`,
  promptCacheCold: "La caché del prompt caducó: con el siguiente mensaje el modelo vuelve a leer toda la conversación a precio completo, y empieza una caché nueva.",
  promptCacheStats: (percent: string, cached: string, total: string, ago: string) =>
    `Tasa de aciertos de la caché del prompt en esta conversación: ${percent} (${cached} de ${total} tokens de entrada leídos desde la caché). Última solicitud al modelo hace ${ago}. La caché de Antigravity no tiene un tiempo de caducidad fijo.`,
  promptCacheWarmingArmed: (next) =>
    `Mirador mantendrá caliente la caché del prompt mientras no estés, con mensajes cortos que la conversación no muestra. El primero irá en ${next}.`,
  promptCacheWarmingNow: (count) =>
    count > 0
      ? `Manteniendo caliente la caché del prompt con un mensaje corto que la conversación no muestra (${count} enviados hasta ahora).`
      : "Manteniendo caliente la caché del prompt con un mensaje corto que la conversación no muestra.",
  promptCacheKeptWarmActive: (count, ago, next) =>
    `Mirador mantuvo caliente la caché del prompt mientras no estabas, con ${count} ${count === 1 ? "mensaje corto" : "mensajes cortos"} que la conversación no muestra, el último hace ${ago}. El siguiente en ${next}.`,
  promptCacheKeptWarmStopped: (count, ago, reason) => {
    const why = {
      "cost-cap": " Se detuvo porque otro mensaje costaría más que volver a calentar la caché.",
      "time-cap": " Se detuvo al alcanzar el límite de una hora.",
      "cache-missed": " Se detuvo porque el último mensaje no acertó la caché.",
      unanswered: " Se detuvo porque el agente no respondió al último mensaje.",
      compacted: " Se compactó la conversación al terminar de mantenerla caliente.",
    };
    return `Mirador mantuvo caliente la caché del prompt mientras no estabas, con ${count} ${count === 1 ? "mensaje corto" : "mensajes cortos"} que la conversación no muestra, el último hace ${ago}.${reason ? why[reason] : ""}`;
  },
  quota: (limit, percent, resetsIn) =>
    `Límite de uso ${limit} de tu plan: ${percent} usado${resetsIn ? `, se reinicia en ${resetsIn}` : ""}.\n\nEl agente lo informa después de cada respuesta, para la cuenta del perfil de esta conversación.`,
  statuslineCommand: (command) =>
    `Tu línea de estado, impresa por: ${command}.\n\nEl host la ejecuta como lo hace Claude Code: el JSON de línea de estado de Claude Code por stdin (modelo, cwd, sesión, transcripción, ventana de contexto, costo) y el entorno del perfil de la conversación. Cambia aquí a la línea de estado integrada.`,
  statuslineBuiltIn: (command) =>
    `La línea de estado integrada.\n\nLa configuración de Claude Code define un comando de línea de estado (${command}); cambia a él aquí.`,
  canvasOlder: "Muestra el elemento anterior del lienzo.",
  canvasNewer: "Muestra el elemento siguiente del lienzo.",
  canvasHistory: "Todo lo que el agente dibujó o preguntó en esta conversación, lo más reciente primero.",
  canvasPageTab: "Vuelve a lo que el agente mostró en el lienzo.",
  canvasMore:
    "Lo que puedes hacer con lo que muestra el lienzo: buscar texto en la página, copiarla o guardarla, abrirla en una ventana propia, pasar al elemento anterior o siguiente, o vaciar el lienzo (no se elimina nada: se queda en el historial). En un panel estrecho también están aquí los otros botones de la barra, y las aplicaciones que usan otras conversaciones de este espacio de trabajo.",
  canvasPoint:
    "Señala algo de la página para preguntarle al agente sobre ello o pedirle que lo cambie: un clic elige el elemento resaltado bajo el ratón, en lugar de hacer lo que hace la página, y arrastrar dibuja un recuadro alrededor de un área, que se envía como imagen. Esc lo detiene. Para preguntar sobre un texto, solo selecciónalo.",
  pageMarkChange: "Dile al agente qué cambiar ahí: vuelve a mostrar la página con el cambio hecho.",
  pageMarkAdd: "Pon este comentario en la lista y quédate en el modo de puntero: los comentarios sobre varias partes de la página van al agente juntos, en un solo mensaje.",
  pageMarkBatchChange: "Envíalos todos a la vez y pide la página de nuevo con todos ellos aplicados.",
  canvasMarkBatch: "Los comentarios que has puesto en partes de esta página, esperando para enviarse al agente juntos.",
  canvasQuestionsWaiting: "Una pregunta del agente espera tu respuesta detrás de este archivo. La trae de vuelta.",
  canvasEditsWaiting: "Muestra la edición que el agente espera que permitas o rechaces.",
  canvasChanges: "Los archivos que cambió este turno, o todos los cambios sin commit, con sus cambios de línea.",
  canvasFile: "El archivo que abriste desde un enlace, tal como estaba entonces en la máquina del host.",
  shownFileDownload: "Descarga el archivo de la máquina del host a este dispositivo.",
  canvasApp: "La aplicación que esta conversación tiene abierta, que tú y su agente cambian juntos. Otra conversación del espacio de trabajo tiene su propio documento.",
  canvasWorkspaceTab: "La pestaña de un plugin para este espacio de trabajo, la misma en cada una de sus conversaciones.",
  canvasRoomTab: "La pestaña de un plugin para esta sala, compartida por todos en ella.",
  canvasChecklist:
    "Los pasos del trabajo del agente, marcados a medida que los termina. Tú también puedes marcar cualquiera: el agente se entera de tus marcas con tu siguiente mensaje.",
  checklistDismiss: "Quita la checklist del lienzo para siempre. No vuelve hasta que el agente publique una nueva.",
  checklistPlan: "La propia lista de tareas del agente, tal como la actualizó por última vez. Solo el agente las marca.",
  changesScope: {
    turn: "Los archivos que difieren de como estaban cuando empezó este turno, tal como los dejó el agente o cualquier otra cosa.",
    uncommitted: "git status: los archivos que difieren del último commit, y los archivos fuera del proyecto que el agente editó en esta conversación.",
    session:
      "Todos los archivos que el agente cambió con sus herramientas de edición en esta conversación, incluso donde un turno posterior lo revirtió, y los archivos escritos mientras se ejecutaban sus comandos, incluidos la salida del build y sus commits. Un archivo que eliminó un comando, o que escribió más tarde un trabajo que dejó en ejecución, no figura en la lista, ni tampoco uno que escribió otra conversación de esta carpeta, según lo indican las llamadas a herramientas que nombran el archivo mientras se ejecutaba.",
  },
  changesView: {
    list: "Cada archivo cambiado en su propia fila, con su ruta completa. Se recuerda en este navegador.",
    tree: "Los archivos cambiados en sus carpetas. Haz clic en una carpeta para contraerla. Se recuerda en este navegador.",
    all: "Todos los archivos del proyecto en sus carpetas, con los cambiados marcados. Solo las carpetas que contienen un cambio empiezan abiertas. Se recuerda en este navegador.",
  },
  changesFoldAll: "Contrae todas las carpetas, para que solo se vea el nivel superior. Haz clic en una carpeta para abrirla de nuevo.",
  changesIgnored: "Muestra u oculta los archivos que git ignora y que escribieron los comandos del agente, como la salida del build. Se recuerda en este navegador.",
  changesEditedByAgent: "Los archivos del proyecto que el agente de esta conversación cambió con sus herramientas de edición en este turno.",
  changesChangedOtherwise:
    "Los archivos del proyecto que cambiaron en este turno sin las herramientas de edición del agente: por comandos que ejecutó el agente, por ti, o por otra conversación o herramienta que trabaja en esta carpeta.",
  changesOthersMayHaveWritten:
    "Escritos mientras se ejecutaban los comandos de esta conversación, pero también mientras otra conversación de esta carpeta ejecutaba un comando o una edición, y lo que ejecutaron las dos no indica cuál lo escribió. Los archivos que solo nombran las llamadas a herramientas de otra conversación se omiten.",
  changesFromCommit: "Un commit desde que empezó el turno cambió este archivo, como el de un pull o uno del propio agente.",
  changesRefresh: "Carga la lista de nuevo. También se carga después de cada llamada a una herramienta que termina el agente y cuando termina el turno.",
  changesCommit: "Haz commit de archivos de esta carpeta con un mensaje que escribes tú. Los cambios de esta conversación empiezan marcados; lo que preparaste tú mismo queda como está.",
  mergeAskAgent: "Envía al agente un mensaje para que haga rebase de sus commits sobre la rama y resuelva los conflictos. Vuelve a fusionar cuando termine.",
  changesMerge: "Lleva los commits de este worktree a la rama activa de la carpeta del proyecto y actualiza también sus archivos. Si la rama avanzó, primero se hace rebase sobre ella. No cambia nada si hay conflictos o si se sobrescribirían cambios sin commit en la carpeta del proyecto.",
  commitOthers: "Los demás cambios sin commit de la carpeta: tuyos, de otra conversación, o un archivo que borró un comando de esta conversación y que nada vincula a ella. Marca los que este commit también debe llevar.",
  commitConfirm: "Hace commit de los archivos marcados tal como están ahora, enteros. El commit es tuyo: se aplican tu identidad de git, tu firma y tus hooks. ⌘Enter hace lo mismo.",
  changesByAgent: "El agente de esta conversación cambió este archivo con sus herramientas de edición.",
  changesOpenInEditor: "Abre el archivo en su primera línea cambiada, en el editor que elijas en Configuración › Archivos y enlaces.",
  editInEditor: "Abre el archivo en la app Editor, junto a esta conversación.",
  changesCodeBack: "Vuelve al lugar de donde viniste (botón atrás del ratón, ⌘[ o Alt+←).",
  changesCodeForward: "Avanza al siguiente lugar que visitaste (botón adelante del ratón, ⌘] o Alt+→).",
  changesCodeViewDiff: "Vuelve al diff de este archivo en Cambios.",
  changesCodeClose: "Cierra este archivo y vuelve a Cambios (Esc).",
  editDiffStyle:
    "Unificada muestra las líneas antiguas y nuevas en una sola columna; Dividida muestra la versión antigua a la izquierda y la nueva a la derecha. Se recuerda en este navegador.",
  roomGifPicker: "Elegir, buscar, subir o enlazar un GIF (o escribir /gif)",
  gifProvider: "Qué biblioteca de GIFs buscan las salas cuando abres el selector de GIFs o escribes /gif.",
  gifFilter: "Clasificación máxima para la búsqueda de GIFs. Sin filtro incluye todas las clasificaciones en lugar del filtro solo G de Slack.",
  gifApiKey: "Tu clave API del proveedor de GIFs elegido. Se guarda en esta máquina y no se vuelve a mostrar; también puedes definir KLIPY_API_KEY o GIPHY_API_KEY en el entorno del host.",
  attachFiles: "Adjuntar archivos: las imágenes entran como pegadas y los demás archivos como la ruta de una copia en esta máquina",
  emojiPicker: "Insertar un emoji (o escribir :código:)",
  roomReact: "Añadir una reacción",
  roomEditMessage: "Editar mensaje",
};

export const waitingHints: Messages["waitingHints"] = {
  permission: "Esperándote: el agente espera a que apruebes una herramienta.",
  question: "Esperándote: el agente te hizo una pregunta en el lienzo.",
  network: "Esperándote: su sandbox retiene una conexión hasta que permitas o rechaces el sitio al que quiere llegar.",
  finished: "Listo: el turno terminó mientras mirabas otra cosa. Abrir la conversación lo borra.",
  error: "Falló: el turno se detuvo con un error mientras mirabas otra cosa. Abrir la conversación lo borra.",
  unread: "No leída: la marcaste para volver a ella. Abrir la conversación lo borra.",
};

export const statusHints: Messages["statusHints"] = {
  idle: "Inactivo: espera tu siguiente mensaje.",
  starting: "Iniciando: el host está iniciando el proceso del agente o reanudando la sesión en él.",
  running: "En ejecución: el agente está trabajando en tu mensaje. Esc o Detener cancela el turno.",
  error: "Error: el agente no pudo iniciarse ni reanudarse. Los detalles están bajo el encabezado.",
};
