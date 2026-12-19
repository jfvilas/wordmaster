# Wordmaster · PLAN

> Plan de ingeniería. El qué y el porqué están en [PRD.md](PRD.md) (D1–D26 cerradas el 2026-12-12); aquí solo
> el cómo, por fases. Cada fase termina en algo que se puede probar y se cierra con tests en verde.
> Append-only: lo que cambie se marca, no se borra.

## Punto de partida (verificado 2026-12-12)

- Scaffolder: `tools/create-kwirth-plugin.mjs --id wordmaster --publisher @jfvilas --tags game`. Genera un canal
  `resourced: true`, `sources: [KUBERNETES]` y los ficheros de front de un canal de pods. **Hay que quitar lo que
  sobra** (assets de pod, `addObject`, etc.): Wordmaster no toca el cluster.
- Rutas públicas: el core monta el `router` del canal **sin middleware de autenticación** cuando el canal declara
  `providesRouter = true` y `routerAlias` (`back/src/tools/ClusterRouting.ts:20-58`, `back/src/index.ts:2359-2365`,
  hot-install en `:2022-2030`, hot-reload en `:2497-2499`). URL: `<rootPath>/channel/wordmaster/…`.
  Referencias: `plugins/specula/src/back/api/SpeculaApi.ts` (API v1, openapi y router delegado para el
  hot-reload) y `plugins/iria-demo/src/back/index.ts:44-88`.
- Bundle del back: **express no puede ser external** (el back se carga desde un temporal sin `node_modules`). Hay
  que copiar el mapeo de `plugins/iria-demo/build.mjs` (`external: ['knex', 'pg']`).
- Postgres: `@kwirthmagnify/kwirth-common-sql/back` (`ensureDb`, `getDb`, `ensureSchemaOnce`). Plantilla:
  `plugins/iria-demo/src/back/db/`.
- Admin: comandos del canal por websocket, con la escalera `['', 'none', 'cluster', 'admin']` y
  `getScopeCatalog`, como iria-demo. **Ninguna operación de admin va por el router público.**

## Estructura

```
src/common/   tipos y motor puro del juego (normalizar, puntuar) — lo usan el back, la página y los tests
src/back/     canal, router público (api/), db/ (Connection, Schema, repositorios), calendario
src/public/   página del juego: TS + CSS, compilada por esbuild a un string que el back sirve incrustado
src/front/    consola de admin dentro de Kwirth
tests/        unitarios (node:test + c8)
e2e/          Playwright: jugador y admin
```

## Tipos nuevos de F0–F2 (a validar ANTES de programar)

Todos en `src/common/WordmasterTypes.ts`: cruzan del back a la página pública, a la consola de admin y a los tests.

```ts
export const WORD_LENGTH = 5
export const MAX_ATTEMPTS = 6
export const WORDMASTER_ROUTER_ALIAS = 'wordmaster'     // <root>/channel/wordmaster
export const API_V1 = '/api/v1'

// Resultado de una letra (PRD §5)
export enum EHint { CORRECT = 'correct', PRESENT = 'present', ABSENT = 'absent' }

// Por qué no se acepta un intento. Un intento rechazado NO gasta intento (RF4)
export enum EGuessRejection {
    LENGTH = 'length',              // no tiene 5 letras
    ALPHABET = 'alphabet',          // lleva algo que no es una de las 27 letras (tras normalizar)
    NOT_A_WORD = 'not-a-word'       // no está en «intentos válidos»
}

// Errores de la API pública (cuerpo de cualquier 4xx/5xx)
export enum EApiError {
    BAD_REQUEST = 'bad-request',        // 400: cuerpo mal formado, más de 6 intentos, intentos después de acertar
    FORBIDDEN = 'forbidden',            // 403: pedir la solución de hoy o del futuro (RF12)
    NOT_FOUND = 'not-found',            // 404: ruta o día que no existe
    DAY_OVER = 'day-over',              // 409: el intento es de un día que ya no es hoy
    RATE_LIMITED = 'rate-limited',      // 429
    DISABLED = 'disabled',              // 503: juego público apagado (RF18)
    NOT_READY = 'not-ready'             // 503: no hay soluciones con las que asignar el día
}
export interface IApiErrorBody { error: EApiError, message: string }

// GET /api/v1/today (RF10). Nunca la palabra
export interface IToday { date: string /* YYYY-MM-DD */, number: number, length: number, maxAttempts: number }

/*  POST /api/v1/guess (RF11). El back NO guarda partidas (D6): el navegador manda TODOS los intentos de su
    partida, el nuevo el último, y el back los rejuega. Así sabe si es el 6.º o si ya había acertado, sin
    sesión. El `date` ata la partida a su día: si ya no es hoy, 409 DAY_OVER. */
export interface IGuessRequest { date: string, guesses: string[] }
export interface IGuessResponse {
    accepted: boolean
    rejection?: EGuessRejection     // accepted = false
    hints?: EHint[]                 // del último intento, cuando se acepta
    over: boolean                   // acierto o 6.º intento
    won: boolean
    solution?: IRevealedWord        // solo cuando over = true (D4)
}

// Una solución ya revelable: al terminar la partida o de un día pasado (RF12)
export interface IRevealedWord { date: string, number: number, word: string /* normalizada */, display: string /* con tildes (D15) */, raeUrl: string }

// Ajustes (RF18), una fila en Postgres
export interface IWordmasterSettings {
    timeZone: string                // IANA, por defecto 'Europe/Madrid' (D2)
    startDate: string               // YYYY-MM-DD de la partida #1
    pageTitle: string
    publicEnabled: boolean
    rateLimitPerMinute: number      // por IP (RF14); por defecto 60
}

// Palabra del diccionario (RF15). F5 le añadirá el estado de la comprobación DLE
export interface IWordmasterWord { word: string, display: string, isSolution: boolean }

// Un día del calendario (RF16, D5)
export interface ICalendarDay { date: string, number: number, word: string, display: string, pinned: boolean /* fijado por el admin */ }

// Estadísticas agregadas de un día (RF17, D6)
export interface IDailyStats {
    date: string
    started: number                 // 1.er intento aceptado
    finished: number                // acierto o 6.º intento
    won: number
    distribution: number[]          // [i] = aciertos en i+1 intentos (longitud MAX_ATTEMPTS)
}

// Scopes de la consola (como iria-demo): VIEW ve, ADMIN cambia. 'admin' global de Kwirth por encima
export enum EWordmasterScope { VIEW = 'wordmaster$view', ADMIN = 'wordmaster$admin' }
```

Funciones puras (no son tipos, para que se vea el contrato): `normalizeWord(raw: string): string | undefined`
(D3) y `scoreGuess(guess: string, solution: string): EHint[]` (D1).

Se **borran** los tipos de canal de pods que genera el scaffolder (`IWordmasterData.messages`, `IAsset`…). Los
mensajes de canal de la consola (comandos y respuestas) son de F4 y se validarán en F4.

## Tipos nuevos de F3–F4 (a validar ANTES de programar)

**F3 — SPA móvil** (`src/public/Types.ts`; viven solo en el navegador, en `localStorage`, nunca viajan):

```ts
// Una partida, guardada por día: recargar la deja igual (RF6)
export interface IStoredGame {
    date: string
    number: number
    guesses: string[]               // solo los aceptados, normalizados
    hints: EHint[][]                // [i] = pistas de guesses[i]
    over: boolean
    won: boolean
    solution?: IRevealedWord        // cuando over
}

// Las estadísticas del jugador (RF7)
export interface IPlayerStats {
    played: number
    won: number
    currentStreak: number
    maxStreak: number
    distribution: number[]          // [i] = ganadas en i+1 intentos
    lastFinishedDate?: string       // para no contar dos veces el mismo día
    lastWonDate?: string            // la racha sigue si el día anterior se ganó
}

// Pantallas de la SPA (router por hash, para que el modo party de F6 añada las suyas)
export enum ESpaScreen { LANDING = 'landing', GAME = 'game', STATS = 'stats', HELP = 'help' }
```

**F4 — consola de admin** (`src/common/WordmasterTypes.ts`, mensajes del canal por websocket, como IRIA Demo):

```ts
export const WORDMASTER_REQUEST = 'wordmastermessage'
export const WORDMASTER_RESPONSE = 'wordmastermessageresponse'

export enum EWordmasterCommand {
    OVERVIEW = 'overview',              // VIEW: recuentos, URLs, canAdmin
    LIST_WORDS = 'listwords',           // VIEW: búsqueda paginada
    IMPORT_WORDS = 'importwords',       // ADMIN: texto, una palabra por línea, como soluciones o como intentos válidos
    SET_SOLUTION = 'setsolution',       // ADMIN: marcar o desmarcar una palabra como solución
    DELETE_WORD = 'deleteword',         // ADMIN: no si ya es o va a ser la palabra de algún día
    EXPORT_WORDS = 'exportwords',       // VIEW: texto para descargar
    GET_CALENDAR = 'getcalendar',       // VIEW: pasados y próximos 30 días
    PIN_DAY = 'pinday',                 // ADMIN: fijar la palabra de un día futuro (debe ser solución)
    GET_STATS = 'getstats',             // VIEW: contadores por día en un rango
    GET_SETTINGS = 'getsettings',       // VIEW
    SET_SETTINGS = 'setsettings'        // ADMIN
}

export enum EWordmasterMessageSubtype {
    OVERVIEW = 'overview', WORDS = 'words', IMPORT = 'import', EXPORT = 'export',
    CALENDAR = 'calendar', STATS = 'stats', SETTINGS = 'settings'
}

export interface IWordmasterRequest extends IInstanceMessage {
    msgtype: typeof WORDMASTER_REQUEST
    command: EWordmasterCommand
    accessKey: string
    search?: string                     // LIST_WORDS
    offset?: number                     // LIST_WORDS
    limit?: number                      // LIST_WORDS
    solutionsOnly?: boolean             // LIST_WORDS, EXPORT_WORDS
    text?: string                       // IMPORT_WORDS
    asSolutions?: boolean               // IMPORT_WORDS, SET_SOLUTION
    word?: string                       // SET_SOLUTION, DELETE_WORD, PIN_DAY
    date?: string                       // PIN_DAY
    from?: string                       // GET_STATS
    to?: string                         // GET_STATS
    settings?: IWordmasterSettings      // SET_SETTINGS
}

export interface IWordmasterResponse extends IInstanceMessage {
    msgtype: typeof WORDMASTER_RESPONSE
    subtype: EWordmasterMessageSubtype
    canAdmin?: boolean                  // para pintar los botones; el back lo comprueba en cada comando
    words?: IWordmasterWord[]           // WORDS
    total?: number                      // WORDS: total de la búsqueda
    counts?: { words: number, solutions: number }   // OVERVIEW
    today?: string                      // OVERVIEW, CALENDAR: hoy en la zona del juego
    importResult?: IImportResult        // IMPORT
    exportText?: string                 // EXPORT
    calendar?: ICalendarDay[]           // CALENDAR
    stats?: IDailyStats[]               // STATS: un elemento por día del rango, también los días a cero
    settings?: IWordmasterSettings      // SETTINGS, OVERVIEW
}

// Resultado de una importación (RF15)
export interface IImportResult {
    received: number                    // líneas no vacías
    imported: number                    // nuevas o actualizadas
    rejected: string[]                  // líneas que no son una palabra de 5 letras del alfabeto
}
```

En el front, `EWordmasterTab { DICTIONARY, CALENDAR, STATISTICS, SETTINGS }` para las pestañas.

## Tipos nuevos de F5 — ✅ VALIDADOS (2026-12-12; programados antes por orden expresa del usuario: «no te pares»)

En `src/common/WordmasterTypes.ts`:

```ts
// Lo que dice el DLE de una solución
export enum EDleStatus {
    PENDING = 'pending',            // sin comprobar
    VERIFIED = 'verified',          // el DLE tiene la entrada
    MISSING = 'missing',            // el DLE dice que no está
    UNKNOWN = 'unknown'             // no se pudo preguntar (bloqueo, error): se reencola a mano
}

// Estado del comprobador, para la consola
export interface IDleState {
    counts: Record<EDleStatus, number>      // solo soluciones
    running: boolean
    lastError?: string                      // por qué se paró (p. ej. HTTP 403 del DLE)
}

IWordmasterSettings.dleCheckEnabled: boolean          // por defecto true
IWordmasterWord.dleStatus?: EDleStatus                // tal como está guardado; ausente en una palabra que entra
EWordmasterCommand.LOAD_RLA_ES = 'loadrlaes'          // ADMIN: importa las listas RLA-ES que van en el paquete
EWordmasterCommand.GET_DLE = 'getdle'                 // VIEW: estado del comprobador
EWordmasterCommand.CHECK_DLE = 'checkdle'             // ADMIN: reencola las UNKNOWN y (re)arranca
EWordmasterMessageSubtype.DLE = 'dle'
IWordmasterResponse.dle?: IDleState                   // DLE, OVERVIEW
```

Solo en el back (`src/back/dictionary/Dle.ts`): `EDleVerdict { FOUND, NOT_FOUND, BLOCKED, UNCLEAR }` (lo que dice
una página) y `IDleCheckerOptions { urlOf, fetch, intervalMs }` + `TFetch` (inyectables para los tests). Solo en la
herramienta (`src/tools/Hunspell.ts`): `IAffixRule`, `IAffix`, `TAffixes`, `IDicEntry`.
Columnas nuevas en `wordmaster_words`: `dle_status` (default `'pending'`, indexada) y `dle_checked_at`.

## Tipos nuevos de F6 — ✅ VALIDADOS (2026-12-12; programados antes por orden expresa del usuario)

En `src/common/WordmasterTypes.ts` (compartidos back / SPA / consola):

```ts
ROOMS = '/rooms'; PLAYER_HEADER = 'x-wordmaster-player'
EApiError.CONFLICT = 'conflict' (409) · EApiError.LIMIT_REACHED = 'limit-reached' (429)
enum EPartyMode { TOGETHER='together', WINDOW='window', FASTEST='fastest', FEWEST='fewest' }      // D20
enum ERoomStatus { LOBBY, PLAYING, FINISHED, CANCELLED }
enum ERoundStatus { WAITING, PROPOSING, PLAYING, CLOSED, SKIPPED }
enum EPlayState { SITTING_OUT, NOT_STARTED, PLAYING, WON, LOST }      // lo que todos ven de cada jugador en una ronda
ICreateRoomRequest { name, mode, proposeSeconds?, playSeconds?, windowMinutes? }
IJoinRoomRequest { room /* token o código */, name }
IRoomEntry { playerId, room: IRoomView }
IRoomView { token, code?, mode, status, now, proposeSeconds, playSeconds, windowMinutes, windowEndsAt?, me, players, rounds }
IRoomPlayer { seat, name, host, removed, points }          // 'seat' es el id PÚBLICO; el playerId nunca sale
IRoundView { number, proposerSeat, status, deadline?, word?: IRevealedPartyWord, results: IRoundResult[], mine?: IPartyGame }
IRevealedPartyWord { word, display, raeUrl }
IRoundResult { seat, state: EPlayState, attempts?, ms?, points? }
IPartyGame { guesses, hints, over, won, startedAt? }
IPartyGuessReply { accepted, rejection?, room }
IRoomSummary { token, code?, mode, status, hostName, players, rounds, createdAt, startedAt?, endedAt? }   // consola
IWordmasterSettings += partyEnabled, partyMaxPlayers (20), partyRoomsPerClientPerDay (3), partyMaxActiveRooms (50), partyRetentionDays (30)
EWordmasterCommand += LIST_ROOMS='listrooms' (VIEW), CANCEL_ROOM='cancelroom' (ADMIN) · IWordmasterRequest.token? · subtype ROOMS · IWordmasterResponse.rooms?
```

Solo en el back (`src/back/party/RoomEngine.ts`): el documento guardado `IStoredRoom` / `IStoredPlayer` /
`IStoredRound` / `IStoredPlay` / `IRoundPoints` y la clase `RoomError(status, error, message)`.
SPA: `ESpaScreen.PARTY='party'`, `ESpaScreen.ROOM='room'`, `TRoomSeats = Record<token, playerId>` (localStorage).
Consola: `EWordmasterTab.ROOMS = 'rooms'`.

## Fases

### F0 — Esqueleto que arranca
- Limpiar el scaffold: canal autónomo (`cluster: false`, `resourced: false`, `endpoints: []`), sin assets de pod.
- `providesRouter` + `routerAlias = 'wordmaster'`, con el router delegado al estilo de Specula. `GET /health` → 200.
- `build.mjs`: express empaquetado, `knex`/`pg` external, y una entrada nueva para `src/public` que sale como string.
- `db/Connection.ts` y `db/Schema.ts` con `ensureSchemaOnce` (consumer `wordmaster`; `WORDMASTER_DB_CONSUMER` en tests).
- **Hecho cuando**: el plugin carga en el dev desde `dist`, `/channel/wordmaster/health` responde sin login y la
  base `kwirth_wordmaster` existe.

### F1 — Motor del juego (`src/common`)
- `normalizeWord`: mayúsculas, sin tildes ni diéresis, Ñ distinta de N, solo letras del alfabeto de 27 (D3).
- `scoreGuess(guess, solution) → EHint[]` con la regla de repetidas de D1. `EHint` es un enum en common.
- **Hecho cuando**: batería unitaria con repetidas (DEUDA/DUQUE, casos de letra presente dos veces), tildes, Ñ y
  longitudes incorrectas. Cobertura del motor al 100 %.

### F2 — Back: datos y API pública
- Tablas: `words` (palabra, `is_solution`), `calendar` (día, palabra, número; único por día y por palabra),
  `daily_stats` (día, empezadas, terminadas, aciertos, distribución), `settings`.
- Calendario (D5): asignar la palabra del día al primer acceso, de forma atómica, sin repetir; los días
  futuros fijados por el admin se respetan.
- API v1: `GET /api/v1/today`, `POST /api/v1/guess`, `GET /api/v1/solution/:date`, `GET /api/v1/openapi.json`.
  Las estadísticas se cuentan desde `guess` (1.er intento = empezada; acierto o 6.º = terminada).
- Límite de peticiones por IP en memoria; interruptor de juego público → 503.
- **Hecho cuando**: tests de integración contra Postgres (base desechable) cubren los RF10–RF14 y ninguna
  respuesta anterior al final de la partida contiene la solución.

### F3 — Página pública
- `GET /` sirve el HTML con el CSS y el JS incrustados. Tablero 5×6, teclado español con Ñ, teclado físico,
  estado del día y estadísticas propias en `localStorage`, compartir con rejilla de emojis (RF1–RF9).
- Paleta, tipografía y logo propios (D10). Textos en inglés (D11).
- **Hecho cuando**: e2e del jugador (acierto, fallo, intento inválido, recarga a mitad de partida, compartir) en
  móvil y escritorio.

### F4 — Consola de admin
- Pestañas (enum) Dictionary · Calendar · Statistics · Settings. Comandos de canal con scope `admin`.
- Dictionary: cargar y exportar las dos listas, buscar, añadir y quitar (RF15). Calendar: pasados y próximos 30,
  fijar o cambiar días futuros (RF16). Statistics: tabla y gráfico por día, un punto por día (RF17).
  Settings: zona horaria (con aviso, PRD §8), fecha de inicio, título, interruptor; URLs copiables (RF18–RF19).
- Tablas ordenables y redimensionables, como el resto de Kwirth.
- ✅ **Hecho (2026-12-12, `7cfb52a`)**: página para probar el API con el DCE `swagger-ui`
  (opcional, como Specula: `plugins/specula/src/back/api/SpeculaApi.ts` + contrato local
  `SwaggerUiContract.ts`). `GET /api/v1/docs` con `specUrl: '../openapi.json'`; sin el DCE, página que dice que
  hay que instalarlo. Fila «API docs» en las URLs de Settings. Barra de pantalla completa con `ChannelAppBar`
  (common-front 0.5.94). Esperando a que acaben los tests en marcha: no se toca nada que recargue.
- ✅ **Hecho (2026-12-12, `7cfb52a`)**, con Statistics por periodo (`EStatsPeriod`, sin botón Refresh):
  **Settings NO es una pestaña** sino un diálogo, como en todos los plugins.
  Pestañas: Dictionary · Calendar · Statistics (fuera `EWordmasterTab.SETTINGS`). Menú ⋮ en la pestaña /
  hamburguesa + Drawer en pantalla completa (dentro de `ChannelAppBar`), patrón de
  `plugins/iria-demo/src/front/IriaDemoTabContent.tsx`: Settings (engranaje, solo admin), Public page, API docs,
  Exit (`requirements.exit = true`). Diálogo `KwirthDialog` SAVE, contenido de tamaño fijo, URLs copiables arriba.
- **Hecho cuando**: e2e del admin cubre los criterios 6 y 7 del PRD.

### F5 — Diccionario RLA-ES + comprobación DLE (PRD D17)
- Importador de RLA-ES (hunspell `.dic` + `.aff`): palabras de 5 letras, normalizadas, separadas en
  *soluciones* (formas base) e *intentos válidos* (todas). Licencia y atribución en el paquete.
- Comprobador DLE: cola lenta (una petición cada pocos segundos), resultado `verified | missing | unknown` y
  forma con tilde por palabra. Solo entran en el calendario las `verified`. Interruptor en Ajustes.
  ⚠️ Cambiado por P5: el calendario nunca elige `missing`, prefiere `verified` y si no hay, usa las no comprobadas.
  La forma con tilde no se toma del DLE (ya viene de RLA-ES).
- Consola: estado de la comprobación (pendientes, verificadas, ausentes) y botón para lanzarla.
- **Hecho cuando**: tests del importador con un `.dic` de muestra y del comprobador contra un servidor falso
  (los tests nunca llaman a `dle.rae.es`).

### F6 — Modo party (PRD §11)
- Tablas: `rooms` (token UUID de la sala), `room_players` (nombre visible, identificador propio del jugador,
  anfitrión sí/no, palabra propuesta), `room_rounds`, `room_results`. Borrado a los 30 días (D24) en un barrido
  periódico. **Sin emails ni sender** (PRD §11 revisado el 2026-12-12).
- Crear sala devuelve el token; entrar con el token (a mano o por `?room=<token>`) devuelve el identificador del
  jugador, que la SPA guarda en localStorage. Límites de D22 por cliente (`clientOf`). P4: hecho como (b), código
  corto de 6 letras (pendiente de tu validación).
  ⚠️ Cambiado: una tabla `wordmaster_rooms` con la sala como documento, no cuatro (ver Estado).
- Motor de sala: orden de turnos al azar, turno de propuesta con tiempo limitado y paso al siguiente si no hay
  palabra válida (D19), quien propone o pierde su turno no juega esa ronda (D21), los cuatro modos de juego
  (D20). Las soluciones nunca salen antes de tiempo (D26).
- API pública `/api/v1/rooms/…` autenticada por el identificador del jugador; marcador por SSE (D25).
- Página: crear sala (token con copiar y compartir), entrar con token, sala de espera, proponer palabra, jugar
  ronda, clasificación.
- Consola: lista de salas, cancelar, límites (RF27).
- **Hecho cuando**: tests del motor de sala (modos, desempates, ventana que cierra) y e2e de una sala de 3
  jugadores en directo (uno entra por URL, otro tecleando el token) y otra en ventana.

### F6b — Sala y partidas, cinco modos (rediseño del usuario, 2026-12-12/13) — ✅ hecha, tipos VALIDADOS
Sustituye a la sala de F6 (PRD §11 rediseñado: flujo, RF20b, D19–D21, D27). Desaparecen TOGETHER y **WINDOW**.
- **Tipos** (validados por el usuario: «adelante con los tipos»): `EPartyMode` {BASE, FEWEST, FASTEST, SHRINKING,
  PROPOSED}; `ERoomStatus` {OPEN, CLOSED}; `EMatchStatus` {PLAYING, FINISHED, CANCELLED}; `ICreateRoomRequest`
  {name}; `IMatchConfig` {modes, rounds, playSeconds?, proposeSeconds?, pauseSeconds?}; `IRoomView` {…, match?,
  lastConfig?, history}; `IMatchView`, `IStanding`, `IMatchSummary`; `IRoundView` con `mode` y `maxAttempts`;
  comando de consola `CLOSE_ROOM` (antes `CANCEL_ROOM`).
- La sala es un documento (`IStoredRoom`) con `matches[]`; cada partida lleva su config, sus asientos (los que
  estaban al lanzar), sus rondas y `nextRoundAt` (la pausa). Las palabras de los modos 1–4 se sortean al lanzar
  (`drawPartyWords`: no `missing`, no en el calendario, no jugadas en la sala; primero las verificadas).
- API: `POST /rooms/:token/matches` (lanzar), `…/matches/current/cancel` (parar), `…/propose`,
  `…/rounds/:n/guess`, `…/remove`, `…/close`. Fuera `start` y `rounds/:n/open`.
- SPA: entre partidas, clasificación final + configuración del anfitrión (o «esperando») + invitar + jugadores
  + historial; en partida, tablero, propuesta, pausa con cuenta atrás y clasificación.
- Consola: columnas Status / Match / Matches, acción **Close**.
- **Hecho**: 103 tests unitarios y **e2e 15/15** en verde.

### F7 — Publicación — ✅ hecha (0.1.0, 2026-12-14)
- README (qué es, cómo exponer la ruta, API con ejemplos `curl`), guía en `docs/`, icono SVG propio.
- Publicar `@jfvilas/kwirth-plugin-wordmaster`, añadir su entrada al `manifest.json` raíz de jfvilas/kwirth, crear
  el tag y subir con subtree.

## V2 (backlog) — no entra en esta versión

### V2.1 — Jugadores y cuentas (PRD §12, usuario 2026-12-14) — PENDIENTE: validar el PRD y sus tipos
Dos modos de jugador (anónimo, el de hoy; y con cuenta), signup con email opcional validado por un sender de
Kwirth, login en otro dispositivo (código al email o IdP de Kwirth), y borrado de los anónimos con 1 año sin
actividad. Fases propuestas:
- **a)** Id de jugador para todo navegador que juega, estadísticas del día en el back, última actividad y la
  limpieza de anónimos (RF30, RF31, RF37).
- **b)** Signup, validación por email (sender elegido en los ajustes), login por código, cerrar sesión y borrar
  la cuenta; *Your rooms* e historial ligados a la cuenta (RF32–RF36, RF38).
- **c)** IdP de Kwirth (D36). ⛔ Depende de un cambio en el core (acceso a los IdP para los plugins): otro
  producto y otra sesión.

### V2.2 — Modo de party «Minus 1» (usuario 2026-12-17: «abandonamos… déjalo anotado para V2») — PENDIENTE
Como Base pero con una letra y un intento menos: tablero de 4×5 (5 filas, no 6 con una atenuada), puntúa como Base
(N a todo el que acierta a tiempo), palabra sorteada entre las soluciones de 4 letras; Proposed sigue en 5. Se aparcó
por el diccionario: hoy todo es de 5 letras (`WORD_LENGTH`), así que exige:
- **Generador** (`tools/rla-es.mjs`, `buildWordList`, `buildWiktionaryGuesses`): sacar también las de 4 letras con las
  mismas reglas (lemas de Wiktionary, sin plurales/femeninos/formas verbales, Zipf configurable).
- **Datos**: misma tabla `wordmaster_words` (la longitud es la de la palabra); filtrar por 5 el sorteo de la palabra
  del día, Overview y estadísticas; *Regenerate* para las dos longitudes; Import acepta 4 y 5.
- **Party/UI**: `WORD_LENGTH` deja de ser constante en tablero, teclado, cursor, validación de intentos y animaciones;
  la ronda persiste su longitud.
- **Tipos propuestos, SIN validar**: `EPartyMode.MINUS_ONE = 'minus-one'` (tras BASE: los bloques van en el orden del
  enum) e `IRoundView.length: number` (5, o 4 en MINUS_ONE); `IMatchConfig.rounds` gana la clave sola.
- Abierto: filtro por longitud en la lista de palabras de la consola.

## Estado

**2026-12-19 — 0.1.8 en dev, sin publicar: Your word con un select, versiones en How to play** (usuario: «en el móvil
el texto se sale de los botones, creo que es mejor poner un select con las 3 opciones … la versión sale en la página
de stats, pero debería salir en el de how to play»):
- `proposedChoice` (Party.ts) es un `<select class="choice">` Off / Host / Each player (testid `party-proposed`); el
  tope de `MAX_ROUNDS` se comprueba al cambiar y devuelve el valor anterior con un toast. Medido a 360 px: cabe con
  cualquiera de las tres opciones, sin desbordar.
- El pie `Wordmaster vX · Kwirth vY` pasa de Statistics a How to play (testid `help-versions`).
- e2e 02-party 5/5; harness 118/118.

**2026-12-19 — 0.1.7 publicada: Your word por el host o por cada jugador, y palabras por uso** (usuario: «haz bbpm de
la 0.1.7»;
«your word … donde solo propone el dueño de la sala, y your word con un game por jugador de sala»; «no quiero que sea
aleatorio … cuando se usa una palabra hay que añadir en la base de datos un +1 … se propone siempre la que haya sido
usada el menor número de veces»; tipos VALIDADOS: «los tipos valen»).
- **Tipos**: `EProposedBy { HOST = 'host', EACH_PLAYER = 'each-player' }` e `IMatchConfig.proposedBy?` (ausente: sin
  bloque Your word). `rounds[PROPOSED]` se ignora como `rounds[SHRINKING]`: `matchConfig` lo pone a 1 con
  `proposedBy` y a 0 sin él; el lanzamiento lo fija a las rondas jugadas (1 con HOST, una por jugador con
  EACH_PLAYER, en orden barajado) y así queda en `lastConfig`. Más de 50 rondas con EACH_PLAYER: 409. Alias interno
  `TMatchConfig` (la config validada: `Required<>` salvo `proposedBy`, que sigue opcional) — VALIDADO (usuario,
  2026-12-19: «el tipo TMatchConfig vale»).
- **Pantalla**: el selector numérico de Your word pasa a chips **Off / Host / Each player**; el total cuenta una ronda
  por jugador de la sala con Each player; solo, deshabilitado en Off. Una sala con un `lastConfig` anterior se lee
  como Off.
- **Uso de palabras**: columna `wordmaster_words.times_used` (0 por defecto; una tabla anterior la recibe al
  arrancar). +1 cuando una ronda de party se juega (pasa a cerrada: en `withRoom`, misma transacción; también la
  palabra propuesta; cancelada o *skipped* no cuenta), cuando se sortea la palabra del día y cuando un admin la fija
  (la que sustituye, −1). Los sorteos (party y día) toman la de menor uso y, entre las empatadas, al azar.
- Harness 118/118; e2e de partida 5/5 (Host en el match, Each player en el de la consola). Una pasada falló una vez
  en el corte del stream del móvil (la página cortada no releyó la sala tras `visibilitychange`) y en la siguiente
  pasó: intermitente, sin relación con el cambio. Su `afterAll` tampoco pudo restaurar: límites y palabras QXZW se
  devolvieron a mano (60 y 50, leídos el 14-12); la sala «Ana e2e» de esa pasada se cierra sola al día sin uso.

**2026-12-14 — más diccionarios: estudiados y DESCARTADOS** (usuario: «nos quedamos como estamos»). Origen: «cular»
(DLE) no está en ninguna lista: ni en RLA-ES es-ES ni en es.wiktionary ni en en.wiktionary. Medido contra nuestras
listas (5 letras, sin propios ni conjugaciones, Zipf de wordfreq):
- **Apertium** (GPL-2): 170 nuevas; **FreeLing** (AGPL): 650. Licencia incompatible con un plugin MIT que las
  embebe; casi todo anglicismos y tecnicismos.
- **WordNet MCR** (CC BY): 1 207 nuevas, casi todas inglés, latín científico o topónimos (una línea es un
  significado: «desliz deslizamiento slide»); además da plurales y nombres propios como lemas. No sirve ni filtrado
  por Wiktionary (0 nuevas: lo de Wiktionary ya está) ni para ascender a solución.
- **Sinónimos de LibreOffice** (OpenThesaurus, LGPL 2.1): 54 nuevas, ~10-15 buenas. No compensa.
- **Solo es-ES** (usuario): las variantes regionales de RLA-ES no se usan.
- **DLE de la RAE**: sigue bloqueado (Cloudflare, P5); saltarlo con otro User-Agent no se hace (protección
  deliberada y aviso legal). Lo legítimo sería su API oficial, con convenio.
- Sin medir: en.wiktionary (sección Spanish, 1,1 GB). wordfreq sabe «cular» (Zipf 1,66) pero no es un diccionario.
Lo que falte se mete con **Import** desde la consola.

**2026-12-14 — 0.1.6 publicada: la palabra del día como la partida, y soluciones sin flexiones** (usuario: «el
ajuste de las cuadrículas y teclado no lo has aplicado al today's word», «en las rondas de menos tries, las filas
extra deben estar atenuadas, pero sí aparecer», «¿estamos seguros de que es todo nombre, sustantivo, verbo o adverbio
sin declinar?» → «sí, arréglalo así»).
- La palabra del día usa el mismo `boardFitter`/`boardArea` que la partida: el tablero llena el hueco hasta el
  teclado y la letra crece con la casilla. Una ronda de menos intentos pinta las 6 filas, las que sobran con `row off`
  (opacidad 0,25).
- Candidatos a solución (`solutionLemmas`): una forma de género o verbal («Forma adjetiva», «Forma sustantiva»,
  «Forma verbal») solo con un sentido de lema de uso en España (sin región que no sea Spain ni marca de época o
  registro): quedan línea, clara, orina, acabe; salen vieja, entro, huele, demos. Fuera los verbos pronominales
  (darse) y el sustantivo o adjetivo que es plural de una entrada de RLA-ES (`isPluralOfEntry`: fajas, taxis, soles;
  antes y ellos quedan). 2 676 → 2 645 candidatos; 29 soluciones menos a Zipf 2, ninguna nueva. Siguen corta, ciega,
  amiga, viuda… (Wiktionary les da un sentido común): se desmarcan a mano.
- *Regenerate solutions* también desmarca las palabras que RLA-ES da como intento válido (salvo las marcadas a mano):
  sin eso, una instalación anterior conservaría como solución las que salen de los candidatos.
- Estudiada y descartada **rae-api.com** (no oficial): su lemario mezcla nombres propios, formas verbales y
  femeninos (lópez, quedó, nueva con `lemma: true`) y le falta ética; no sirve ni para filtrar ni para añadir.
Harness 114/114.

**2026-12-14 — 0.1.5 publicada: la partida, sin scroll** (usuario: teclado con menos margen y separación, «el
teclado debe ser lo último… no quiero scroll en modo partida», «esto se puede llevar a una línea sola», «las
cuadrículas tienen que ocupar todo el espacio disponible», «que la letra crezca con la casilla»). Teclado: 4 px a
los bordes (antes los 12 de `#app`, con margen negativo), 4 px entre teclas y 6 entre filas. Jugando una ronda, la
sala lleva una sola línea (`Round 4 of 5 · Base`, la cuenta atrás y STOP) y el tablero con su teclado al fondo; la
clasificación y las rondas jugadas, en la pausa. El tablero llena el hueco entre esa línea y el teclado con casillas
cuadradas: lo MIDE `fitBoard` (`ResizeObserver`), porque `cqh` en un área flexible vale 0 en Chromium (el primer
intento dejó el tablero sin ancho); la letra es el 45 % de la casilla (`--tile`). Medido sin interfaz de 360×640 a
1280×720: centrado, sin scroll, estable al escribir. Harness 113/113, e2e de partida 5/5.

**2026-12-14 — 0.1.4 publicada: versiones al pie de Statistics** (usuario: «en la página de estadísticas que se
imprima la versión de kwirth y la del plugin en pequeñito alineado al fondo de la pantalla», «en el juego público»).
La página lleva las dos en `#app` (`data-version`, `data-kwirth-version`, como ya llevaba `data-title`); la de
Kwirth es `backChannelObject.kwirthVersion`. La pantalla `#/stats` las pinta en pequeño al fondo
(`stats-versions`); sin la del core, solo la del plugin. Sin cambios en la API ni tipos nuevos. Harness 113/113.

**2026-12-14 — 0.1.3 publicada: la actualización conserva el diccionario** (usuario: «sí a las dos, y bbpm de la
0.1.3»). La 0.1.2 añadió `manual_solution`, pero el esquema solo creaba tablas que no existían: una instalación de la
0.1.0 o la 0.1.1 con su diccionario fallaba al actualizar («column does not exist»). Ahora `ensureSchema` añade la
columna a una tabla anterior (`hasColumn` + `alterTable`); las `dle_status`/`dle_checked_at` de la 0.1.0 se quedan
(tienen valor por defecto y nadie las lee). Test nuevo `tests/schema.test.ts`: la tabla de la 0.1.0 a mano, con su
palabra, pasa por el esquema dos veces. Harness 112/112. Salió a la luz en dev al quitar Wordmaster de
`kwirth-dev.json`: el back cargó la 0.1.0 instalada desde el marketplace.

**2026-12-14 — 0.1.2 publicada** (usuario: «cl9 y bbpm de wordmaster»). Recoge lo de abajo desde la 0.1.1: carga
automática del diccionario, soluciones por lema y Zipf configurable con *Regenerate solutions*, `manual_solution`,
salto a la RAE, filtro del diccionario, calendario en dos tablas, estadísticas con la palabra del día y las tablas
en `useStandardTable` de common-front 0.5.99 (fuera la copia local del hook). Harness 111/111 (cobertura 94,88 % ·
91,86 % · 89,34 %), e2e 16/16. En dev el diccionario se volvió a cargar con Load RLA-ES + Load Wiktionary (7 422
palabras, 2 437 soluciones). Lo siguiente sigue siendo V2.1.

**2026-12-14 — Marca a mano que se respeta (`manual_solution`)** (usuario: «si añado a mano algo como solution
¿se mantiene al importar?» → «sí, adelante con manual_solution»).
- `IWordmasterWord.manualSolution` y columna `wordmaster_words.manual_solution`: la pone `SET_SOLUTION` (marcar
  o desmarcar). `setSolutions` (Regenerate, las cargas) se salta esas palabras y el merge de `upsertWords` no sube
  una que se desmarcó a mano (`is_solution OR (excluded.is_solution AND NOT manual_solution)`).
- En la tabla, «by hand» con tooltip junto al check. Diccionario: también salto a la RAE (`dle.rae.es`), filtro
  Solutions / Valid guesses / All words y la tabla de `useStandardTable` de common-front 0.5.99.
- Dev, sin migraciones: se borró `wordmaster_words` (iba con `dle_status`/`dle_checked_at` sobrantes del
  comprobador DLE). Se pierden las palabras importadas fuera de las listas y las marcas actuales; el diccionario
  se vuelve a cargar con Load RLA-ES + Load Wiktionary (o él solo en el siguiente arranque del back, por `seedDictionary`).
- Harness 111/111; e2e de consola 11/11 (comprueba «by hand»).

**2026-12-14 — Soluciones por Wiktionary y frecuencia configurable** (usuario: faltaban acebo, ácaro, avena;
«básate en Wiktionary», «genera con 2», «quiero configurar Zipf y regenerar en la consola»).
- Candidatas = palabras de RLA-ES que Wiktionary titula como lema (Sustantivo, Adjetivo, Adverbio, Verbo,
  Preposición, Conjunción, Pronombre; no propio) y que no da como «Forma del plural de». Fuera las reglas propias
  (formas base por flags, sueltas). `RLA_ES_CANDIDATES` lleva cada una con su Zipf: 2 676 candidatas; con 3 → 1 297
  soluciones, con 2 → 2 021, con 1,5 → 2 274.
- Ajuste `solutionMinZipf` (2 por defecto, 0–7) y comando `REGENERATE_SOLUTIONS` (botón *Regenerate solutions*):
  aplica el umbral en los dos sentidos a las candidatas; lo importado y lo de Wiktionary conserva sus marcas.
- Se pierden como solución (Wiktionary no tiene su página de lema): funda, cobro. Se pueden marcar a mano.
- Además: estadísticas con la palabra de cada día; calendario en dos tablas (próximos a la izquierda, jugados a la
  derecha). Harness 110/110, cobertura 94,84 % · 91,77 % · 89,25 %.

**2026-12-14 — 0.1.2: carga automática del diccionario** (usuario: «carga automática pero mantén los botones, la
RAE se actualiza una vez al año»). `startChannel` llama a `seedDictionary()`: con el diccionario vacío carga
RLA-ES y Wiktionary; con palabras no toca nada. Los botones Load RLA-ES / Load Wiktionary se quedan para recargar
tras una versión con listas nuevas (solo añaden y actualizan). Harness 109/109 (`seed.test.ts`, BD propia vacía),
cobertura 94,62 % · 91,19 % · 88,75 %.

**2026-12-14 — 0.1.1: fuera el comprobador del DLE** (usuario; P5 cerrada abajo). Harness 108/108 (salen los 5
tests del comprobador), cobertura 94,6 % · 91,15 % · 88,6 %.

**2026-12-14 — F7 hecha: publicada `@jfvilas/kwirth-plugin-wordmaster` 0.1.0** (usuario: «el juego es 100%
funcional, así que cl9 y bbpm» = QA dada y autorización de publicar).
- CL9: harness 113/113 (cobertura 94,77 % líneas · 91,27 % ramas · 89,01 % funciones), e2e 16/16,
  `docs/qa/test-metrics-history.md` + sus dos gráficas, README al día (rondas por modo, juego en solitario,
  *Your rooms* y `leave`, Your word puntúa como Base, tocar una casilla) con tres capturas en `docs/screenshots/`.
- Tag `plugin/wordmaster@0.1.0`, subtree en jfvilas/kwirth y entrada en su `manifest.json`.
- Lo siguiente es V2.1 (jugadores y cuentas), arriba en el backlog.

**2026-12-14 — UX de la party y del tablero (usuario). Pendiente de tu QA; sigue PARADA EN EL GATE de F7.**
- **Rondas por modo** (PRD §11, revisión del 2026-12-14): `IMatchConfig` pasa a `rounds: Record<EPartyMode, number>`
  + `shrinking: number[]` (validado). Se juegan por bloques en el orden de la tabla; Reducción progresiva = las
  rondas de 6/5/4/3/2 intentos que marque el anfitrión. El set-up: un − n + por modo y las fichas de intentos;
  durante el match, «Round x of y · modo» y en la pausa la ronda que viene.
- **El anfitrión puede jugar solo**; *Your word* solo con dos jugadores o más (back y pantalla).
- **Tocar una celda** de la fila que se escribe pone ahí el cursor (juego del día y party); las flechas lo mueven.
- En dev se borraron las 13 salas guardadas (llevaban la config con el formato anterior; sin migraciones).
- 112 tests unitarios y e2e de party 4/4 en verde.

**2026-12-13 — F6b hecha (sala y partidas, cinco modos). Pendiente de tu QA; sigue PARADA EN EL GATE de F7.**
103 tests unitarios en verde (`party.test.ts`: motor puro — los cinco modos, puntos por puestos y empates,
reducción progresiva 6→2, turnos de propuesta y turno perdido, pausa y ronda siguiente, entrar a mitad de partida,
parar, cerrar, 24 h sin partida; `rooms.test.ts`: API contra Postgres; `router.test.ts`: rutas nuevas y OpenAPI).
**E2E 15/15** (`02-party.spec.ts`: 3 jugadores, partida Base + Tu palabra de 2 rondas con pausa, corte del stream
y resincronización, segunda partida con la config anterior puesta, la consola cierra la sala).
Decisiones mías (revísalas):
- **N** en los puntos = jugadores de la ronda (sin el que propone ni los sentados fuera); en Base, N a cada
  acertante.
- **Más rápido**: el tiempo cuenta desde que se abre la ronda hasta el acierto, al ms; la ronda espera a todos.
- ~~**Reducción progresiva**: los intentos bajan cada vez que sale el modo **en la partida**~~ — sustituido el
  2026-12-14: el anfitrión marca qué rondas (6, 5, 4, 3, 2 intentos) se juegan.
- Se sortean **todas** las palabras de la partida al lanzarla (fuera del bloqueo de la sala); si el diccionario
  no tiene bastantes, el lanzamiento se rechaza.
- El e2e sube a mano el límite de peticiones y de salas por día y los devuelve al final (comprobado: 60 y 3).
- Dev: se borró y recreó la tabla `wordmaster_rooms` (cambió el documento): **se perdieron 24 salas de prueba**.
- Móvil que no refrescaba: no era la caché sino el ciclo de vida de la pestaña. Al volver (`visibilitychange`,
  `pageshow`) la SPA resincroniza la sala y rehace el stream; si el stream se cierra, reintenta cada 3 s.

**2026-12-12 — F7 preparada y PARADA EN EL GATE (no publicado nada).** Me pediste seguir con F7 sin pararme, pero
publicar en npm y subir al repo público no se deshace, y antes hay cosas tuyas sin validar (P4, P5,
P6 y las decisiones de F6). Hecho: README completo (qué es, requisitos, consola, ajustes, DLE, party, API con
`curl`, licencias), descripción del paquete, licencia MIT en `package.json`, y el build copia `README.md` y
`assets/rla-es/` a `dist/`. Sin guía aparte en `docs/`: el README es la guía (evito dos textos que diverjan).
Pendiente tras tu QA, en este orden:
1. `npm run build` (para el watch: lo reinicias tú después) y revisar `dist/` (README, `rla-es/`, `package.json`
   con nombre `@jfvilas/kwirth-plugin-wordmaster` y `license`).
2. `cd dist && npm publish --access public --userconfig ~/.npmrc-jfvilas`; esperar el GET 200 del `.tgz`.
3. En el repo anidado: tag `plugin/wordmaster@0.1.0` y `git push` de master y del tag a su repo propio,
   github.com/jfvilas/wordmaster. (El subtree en jfvilas/kwirth se retiró el 2026-12-14.)
4. En `~/github/jfvilas/kwirth` (solo índice y marketplace), entrada en `manifest.json`: `{"extensionType":"plugin","id":"wordmaster","version":"0.1.0",
   "tags":["game"],"name":"Wordmaster","url":"https://registry.npmjs.org/@jfvilas/kwirth-plugin-wordmaster/-/kwirth-plugin-wordmaster-0.1.0.tgz",
   "description":<la de package.json>,"icon":<el de package.json>,"website":"https://github.com/jfvilas/wordmaster"}`;
   en el README índice, «abierto» → «cerrado»; commit «manifest: wordmaster 0.1.0» y push de master.

**2026-12-12 — F6 hecha (pendiente de tu validación: tipos arriba y decisiones de diseño aquí).**
101 tests unitarios en verde (`party.test.ts`: motor puro — modos, desempates, turno perdido, ventana, quitar,
cancelar, D26; `rooms.test.ts`: API contra Postgres — token y código, límites D22, interruptores, ticker,
retención, consola; `router.test.ts`: HTTP y el stream SSE). **E2E: 14/14 en verde + 1 saltado**
(`e2e/tests/02-party.spec.ts`: 3 jugadores en navegadores separados, uno entra por la URL `?room=`, otro
tecleando el código; 3 rondas en vivo con propuesta, intento inválido, fallo y acierto; consola lista y cancela).
El test del juego del día (F3) **se salta** en este dev: no hay soluciones, así que hoy no tiene palabra
(`No game today on this environment`). Jugará solo cuando el diccionario tenga soluciones.
Decisiones que he tomado sin ti (revísalas):
- **Una tabla** `wordmaster_rooms` con la sala entera como documento JSON (`state_json`) bajo `SELECT … FOR UPDATE`,
  en vez de las 4 tablas del plan (rooms, players, rounds, results). Motivo: cada jugada cambia sala, ronda y
  resultado a la vez; un documento bloqueado es atómico y simple. Las columnas de al lado (estado, modo, anfitrión,
  jugadores, `next_deadline`, `ended_at`) son para la consola, el ticker y la retención.
- **P4 = (b)**, tu propuesta: código corto de 6 letras (sin I ni O), único, válido solo hasta que empieza la sala.
- **Salas por cliente y día (D22) en memoria**, como el límite de peticiones: así no se guarda ninguna IP. Un
  reinicio lo olvida.
- **Un ticker** por proceso (cada 1 s) avanza las salas con plazo vencido y empuja el cambio por SSE; cada hora
  borra las salas terminadas hace más de `partyRetentionDays`. Una sala que nadie empieza se cancela a las 24 h.
  ⚠️ Con varias réplicas de Kwirth el SSE solo llega a los conectados a la réplica que hizo el cambio (el estado en
  BD sí es correcto): para HA haría falta un bus. Hoy Kwirth es una réplica.
- **D19 «no juega esa ronda»** lo he leído así: quien pierde su turno se sienta fuera de la **siguiente ronda que se
  juegue** (la del siguiente que propone). Si encadenan varios, todos se sientan fuera de esa.
- **Puntos**: N = jugadores de la ronda (sin el que propone ni los sentados fuera); empates comparten puesto en
  todos los modos (en *A la vez* y *Ventana* el empate exige mismos intentos y mismo tiempo al ms).
- **Ventana**: las propuestas siguen el turno sin esperar a que se jueguen (15 min cada una); el reloj de cada
  jugador empieza al abrir la ronda (`POST …/rounds/:n/open`). Las rondas no propuestas al cerrar la ventana se
  saltan.
- **Al más rápido**: además se cierra a los `playSeconds` (180 s) si nadie acierta.
- Un intento rechazado se queda escrito (como en el juego del día); el jugador lo borra.

**2026-12-12 — F5 hecha (pendiente de tu validación: tipos arriba, P5 y P6 abajo).** 85 tests en verde
(`KWIRTH_SQL_PORT=5433 npm test`): `wordlist.test.ts` (hunspell y la heurística con un `.aff`/`.dic` de muestra),
`dle.test.ts` (clasificador, comprobador contra un DLE falso, preferencia del sorteo), comandos nuevos en
`console.test.ts`. Ningún test llama a `dle.rae.es` (los de consola inyectan un fetch falso).
- `tools/rla-es.mjs <carpeta de RLA-ES>` genera `src/back/dictionary/RlaEs.generated.ts` (RLA-ES 2.9 es_ES:
  **3009 soluciones, 5789 intentos válidos**) y copia las licencias a `assets/rla-es/`; el build las lleva a
  `dist/rla-es/`. El código de Wordmaster es MIT; los datos de RLA-ES van con su licencia (GPL-3+/LGPL-3+/MPL-1.1+).
- Heurística de «forma base»: la entrada del `.dic` tiene flags propios y no es un plural que dé otra entrada. Las
  entradas sin flags del `.dic` son casi todas conjugaciones irregulares (darán, diera), imperativos con pronombre
  (ámala, amaos) y abreviaturas (aprox): quedan como intentos válidos. Se pierden invariables buenas (ahora, desde,
  atlas, enero). Siguen saliendo palabras raras o arcaicas (jeliz, ragua): el filtro de verdad era el DLE (P5).
- Consola: botón «Load RLA-ES», línea «DLE check» con contadores y «Check again», columna DLE en la tabla,
  interruptor en Settings. El comprobador vive en `globalThis` (una recarga del back lo sustituye).
- Dev: se borró la tabla `wordmaster_words` de `kwirthdev_wordmaster` para recrearla con las columnas nuevas
  (**tenía 0 palabras**: no se perdió nada; calendario, estadísticas y ajustes intactos).
- ⏳ Sin e2e propio de F5: el botón «Load RLA-ES» carga 8 800 palabras de verdad en el dev (no es no destructivo).
  Se valida a mano.

**2026-12-12 — F3 y F4 hechas.** F4 validada por el usuario a mano (consola, menú ⋮ / hamburguesa en la
`ChannelAppBar`, diálogo de Settings, Statistics por periodo, Swagger UI). **E2E de F4: 11/11 en verde**
(`e2e/tests/01-console.spec.ts`; `cd e2e && node_modules/.bin/playwright test`, credenciales en `e2e/.creds.json`
local). No destructivo: importa sus palabras sin sentido (`qxzw*`) como intentos válidos y las borra, no fija ningún
día y devuelve el título leído. ⏳ Falta el e2e de F3 (el juego en la página pública): va con el de F6, que usa la
misma página.

**2026-12-12 — F0, F1 y F2 hechas** (48 tests en verde con `KWIRTH_SQL_PORT=5433 npm test`; cobertura: motor y
días al 100 %, total 97 %).
- F0: canal autónomo, router delegado con alias `wordmaster` (`/health`), build y watch con express y common-sql
  mapeados al core (`back.js` de 29 KB, sin express dentro), esquema en Postgres.
  ⏳ **Falta** cargarlo en el dev (`"wordmaster": "../plugins/wordmaster/dist"` en `back/kwirth-dev.json`) y
  comprobar `/channel/wordmaster/health` sin login. No se hizo porque había un e2e de Agora en marcha y guardar
  ese fichero reinicia el back.
- F1: `normalizeWord`, `scoreGuess` y `raeUrl` en `src/common/Engine.ts`; fechas en `src/common/Days.ts`. El test
  encontró un fallo real: `'ß'.toUpperCase()` es `'SS'`. Ahora se pasa a mayúsculas letra a letra y se rechaza.
- F2: repositorios, API v1 (`today`, `guess`, `solution`, `openapi.json`), límite de peticiones, interruptor.
  Sin cubrir: las ramas de base de datos caída (503 `NOT_READY`) y `listStats`, que se usará en F4.

**Dos fronts** (recordatorio del usuario): la consola de Kwirth (`src/front`) y la **SPA móvil** pública
(`src/public`), que sirve el back. La portada de la SPA es el SVG del usuario, `src/public/wordmaster.svg`
(fondo azul noche, corona, fichas verde/dorado/pizarra): **su paleta manda sobre D10** en F3.

## Abierto
- D15 (enlace a la RAE) obliga a que `words` guarde la forma original además de la normalizada: entra en F2.
  D16 (cabeceras anti-iframe) entra en F3.
- PRD P3 (cómo se gana en cada modo de juego). Solo afecta a F6.
- ~~**P5**~~ — **cerrada el 2026-12-14: opción (c), comprobador quitado en 0.1.1** (usuario: «de qué sirve
  tenerlo?»). Fuera `Dle.ts`, `EDleStatus`/`IDleState`, `GET_DLE`/`CHECK_DLE`, el ajuste `dleCheckEnabled`, la
  línea y la columna de la consola y las columnas `dle_status`/`dle_checked_at` de una BD nueva. El sorteo es al
  azar entre las soluciones. Una BD de 0.1.0 conserva esas dos columnas sin uso (sin migraciones).
- ~~P5 (pregunta original) — el DLE bloquea a los servidores.~~ `dle.rae.es` contesta **403 de Cloudflare
  («Just a moment...»)** a cualquier petición que no sea un navegador: el comprobador no puede verificar nada.
  Lo programado: un 403/429/desafío es `UNKNOWN`, nunca `MISSING`; el comprobador **se para**, dice por qué en la
  consola y espera a «Check again». El sorteo **nunca** elige `missing`, prefiere `verified` y, si no queda ninguna,
  sigue con las no comprobadas (el juego no se para por el DLE). Fijar un día rechaza `missing`.
  Opciones: (a) dejarlo así; (b) pedir a la RAE su API oficial (requiere convenio); (c) quitar el comprobador.
- ~~**P6**~~ — **cerrada el 2026-12-13: lista curada por frecuencia** (usuario). Soluciones = formas base de RLA-ES
  (sin plurales ni conjugaciones) + sueltas que Wiktionary da como lema estándar y nunca como forma (ahora, desde,
  enero), con frecuencia wordfreq (Robyn Speer, CC BY-SA 4.0) **Zipf ≥ 3** (una vez por millón): **1 341
  soluciones** (antes 3 006); el resto, intentos válidos. Plurales: además, una entrada en -es/-s cuyo singular es
  otra entrada (buses, meses) no es solución. Lector msgpack propio en `src/tools/Frequency.ts` (sin dependencia).
- ~~P6 (pregunta original) — calidad de las soluciones sin el DLE.~~ Con la heurística salen ~3000
  soluciones, con alguna rara (jeliz, ragua, deñar). ¿Bastan, o prefieres una lista de soluciones curada a mano
  (p. ej. las 2000 más frecuentes de un corpus) e importada con «Import»?
- ~~**P7** — faltan palabras comunes (p. ej. *pesto*)~~ — **cerrada el 2026-12-13**: Wiktionary como segunda
  fuente, **solo intentos válidos** y **sin conjugaciones verbales** (usuario). `tools/wiktionary.mjs` sobre la
  extracción de kaikki.org (2026-12-11) → `Wiktionary.generated.ts`, 2 384 palabras que RLA-ES no tiene (17 KB);
  licencia CC BY-SA 4.0 en `assets/wiktionary/`. Consola: «Load Wiktionary» (`LOAD_WIKTIONARY`, validado).
- **Sin conjugaciones verbales en ninguna fuente** (usuario, 2026-12-13: «no valen»). RLA-ES: fuera las clases de
  sufijo verbales (conjugación R E I X, participio D, enclíticos À…ú; se quedan las que derivan sustantivos y
  adjetivos: A B P Q T) y las entradas sueltas que Wiktionary solo conoce como forma verbal (darán, andan).
  RLA-ES pasa a 3 010 soluciones y 1 726 intentos (antes 5 789); Wiktionary, 2 682. Dev: borradas 3 764 palabras
  (ninguna solución ni del calendario); quedan 7 418.
- **Comprobación DLE en 403**: Cloudflare bloquea al servidor; recomendado apagar «DLE check» en Settings. El
  sorteo sigue con las no comprobadas.
