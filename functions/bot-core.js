const {
  STATION,
  dailyRanges,
  historyRangeDays,
  normalizeCommand,
  normalizeRows,
  parseDate,
  parseThreshold,
} = require('./lib');
const {
  alertStateFromChat,
  evaluateAlertTransition,
  normalizeAlertPreferences,
} = require('./alert-machine');
const { classifySpeed } = require('./velocity');
const { dailyCentralForecast } = require('./ina-forecast.mjs');

const WEB_URL = 'https://sebasaversa.github.io/rio-en-alerta/';

const COMMANDS = [
  { command: 'estado', description: 'Consultar la altura actual' },
  { command: 'maximo', description: 'Ver o cambiar tu altura máxima' },
  { command: 'pronostico', description: 'Ver los próximos días' },
  { command: 'historial', description: 'Ver las últimas mediciones' },
  { command: 'avisos', description: 'Elegir qué avisos recibir' },
  { command: 'resumen', description: 'Configurar el resumen de las 08:00' },
  { command: 'pausar', description: 'Pausar alertas automáticas' },
  { command: 'activar', description: 'Activar alertas automáticas' },
  { command: 'ayuda', description: 'Mostrar esta ayuda' },
];

const HELP_TEXT = [
  '🌊 *Río en Alerta*',
  '',
  `Te aviso cuando el nivel del ${STATION.river} en ${STATION.name} alcance tu altura seleccionada.`,
  '',
  '• /estado — consultar la altura actual',
  '• /maximo — ver tu altura máxima',
  '• /maximo 2.50 — cambiar tu altura máxima',
  '• /pronostico — ver la hora del máximo previsto de cada día',
  '• /historial 24h — ver las últimas 24 horas',
  '• /historial 7d — resumir los últimos 7 días',
  '• /historial 30d — resumir los últimos 30 días',
  '• /avisos — elegir avisos por altura, crecida, bajante o recuperación',
  '• /resumen — ver el estado del resumen diario',
  '• /resumen activar — recibirlo todos los días a las 08:00',
  '• /resumen pausar — dejar de recibirlo',
  '• /pausar — pausar las alertas',
  '• /activar — volver a activarlas',
  '• /ayuda — volver a ver este mensaje',
  '',
  'Las mediciones se revisan cada hora.',
  `📊 Panel web: ${WEB_URL}`,
].join('\n');

const MAIN_KEYBOARD = {
  inline_keyboard: [
    [
      { text: '🌊 Altura actual', callback_data: 'cmd:estado' },
      { text: '📏 Mi máximo', callback_data: 'cmd:maximo' },
    ],
    [
      { text: '🔭 Pronóstico', callback_data: 'cmd:pronostico' },
      { text: '📈 Historial', callback_data: 'cmd:historial' },
    ],
    [
      { text: '🔔 Mis avisos', callback_data: 'cmd:avisos' },
      { text: '🌅 Resumen diario', callback_data: 'cmd:resumen' },
    ],
    [
      { text: 'ℹ️ Ayuda', callback_data: 'cmd:ayuda' },
    ],
  ],
};

const ALERT_PREFERENCE_TYPES = Object.freeze({
  altura: 'height',
  height: 'height',
  crecida: 'rapidRise',
  rapidrise: 'rapidRise',
  bajante: 'rapidFall',
  rapidfall: 'rapidFall',
  recuperacion: 'recovery',
  recuperación: 'recovery',
  recovery: 'recovery',
});

const ALERT_PREFERENCE_LABELS = Object.freeze({
  height: 'Altura máxima',
  rapidRise: 'Crecida rápida',
  rapidFall: 'Bajante rápida',
  recovery: 'Recuperación',
});

function formatLevel(value) {
  return Number(value).toLocaleString('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatSigned(value, digits = 2) {
  const formatted = Math.abs(Number(value)).toLocaleString('es-AR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${Number(value) > 0 ? '+' : Number(value) < 0 ? '−' : ''}${formatted}`;
}

function formatDate(value, options = {}) {
  const date = value instanceof Date ? value : parseDate(value);
  if (!date) return 'fecha no disponible';
  const formatOptions = {
    dateStyle: options.dateStyle ?? 'short',
    timeZone: 'America/Argentina/Buenos_Aires',
  };
  if (options.timeStyle !== null) formatOptions.timeStyle = options.timeStyle ?? 'short';
  return new Intl.DateTimeFormat('es-AR', formatOptions).format(date);
}

function alertPreferencesKeyboard(value) {
  const preferences = normalizeAlertPreferences(value);
  const button = (key, emoji) => ({
    text: `${preferences[key] ? '✅' : '⬜'} ${emoji} ${ALERT_PREFERENCE_LABELS[key]}`,
    callback_data: `notice:${key}`,
  });
  return {
    inline_keyboard: [
      [button('height', '📏'), button('recovery', '✅')],
      [button('rapidRise', '📈'), button('rapidFall', '📉')],
      [{ text: '↩️ Volver', callback_data: 'cmd:ayuda' }],
    ],
  };
}

function alertPreferencesText(value, active = true) {
  const preferences = normalizeAlertPreferences(value);
  const lines = Object.entries(ALERT_PREFERENCE_LABELS).map(([key, label]) => (
    `${preferences[key] ? '✅' : '⬜'} ${label}`
  ));
  return [
    '🔔 *Tus avisos automáticos*',
    '',
    ...lines,
    '',
    active
      ? 'Tocá un botón para activar o pausar cada tipo de aviso.'
      : 'Todos están temporalmente pausados. Usá /activar para volver a recibirlos.',
    '',
    '_Crecida y bajante rápidas son indicadores estadísticos de Río en Alerta, no alertas oficiales._',
  ].join('\n');
}

function buildAlertMessage(chat, current, events) {
  const details = events.map((event) => {
    if (event.type === 'height') {
      return `🔔 Alcanzó tu altura seleccionada de *${formatLevel(event.threshold)} m*.`;
    }
    if (event.type === 'recovery') {
      return `✅ *Recuperación:* bajó al menos 10 cm por debajo de tu altura seleccionada (*${formatLevel(event.recoveryLevel)} m*).`;
    }
    if (event.type === 'rapidRise') {
      return `📈 *Crecida rápida:* ${formatSigned(event.speedMetersPerHour)} m/h (${formatSigned(event.speedCentimetersPerHour, 1)} cm/h), igual o superior al p95 de ${formatSigned(event.p95MetersPerHour)} m/h.`;
    }
    return `📉 *Bajante rápida:* ${formatSigned(event.speedMetersPerHour)} m/h (${formatSigned(event.speedCentimetersPerHour, 1)} cm/h), igual o inferior al p95 de ${formatSigned(event.p95MetersPerHour)} m/h.`;
  });
  const hasStatisticalEvent = events.some((event) => event.type === 'rapidRise' || event.type === 'rapidFall');
  return [
    '⚠️ *Río en Alerta*',
    `${STATION.river} — ${STATION.name}: *${formatLevel(current.value)} m*`,
    `Medición: ${formatDate(current.date)} ART`,
    '',
    ...details,
    ...(hasStatisticalEvent ? ['', '_Indicador estadístico de Río en Alerta. No constituye una alerta oficial del INA._'] : []),
  ].join('\n');
}

function createBotCore(options) {
  const {
    repository,
    sendMessage,
    answerCallbackQuery = async () => {},
    configureCommands = async () => {},
    getCurrentObservation,
    getForecast,
    getHistory,
    logger = console,
    now = Date.now,
  } = options;

  async function commandEstado(chatId) {
    const current = await getCurrentObservation();
    await sendMessage(chatId, [
      `🌊 *${STATION.river} — ${STATION.name}*`,
      `Altura actual: *${formatLevel(current.value)} m*`,
      `Medición: ${formatDate(current.date)} ART`,
    ].join('\n'), MAIN_KEYBOARD);
  }

  async function commandMaximo(chatId, argument) {
    const data = await repository.getChat(chatId);
    if (!argument) {
      if (!data?.joinedAt) {
        await sendMessage(chatId, 'Primero enviá /start para activar tus alertas.', MAIN_KEYBOARD);
        return;
      }
      await sendMessage(chatId, `📏 Tu altura máxima configurada es *${formatLevel(data.threshold)} m*.`, MAIN_KEYBOARD);
      return;
    }
    const value = parseThreshold(argument);
    if (value === null) {
      await sendMessage(chatId, 'Ingresá un valor mayor a 0 y hasta 6 m, con hasta dos decimales.\nEjemplo: /maximo 2.50', MAIN_KEYBOARD);
      return;
    }
    await repository.setThreshold(chatId, value);
    await sendMessage(chatId, `✅ Tu altura máxima quedó configurada en *${formatLevel(value)} m*.\nPara elegir qué avisos recibir, usá /avisos.`, MAIN_KEYBOARD);
  }

  async function commandPronostico(chatId) {
    const forecastNow = new Date(now());
    const forecast = await getForecast(forecastNow).catch((error) => {
      logger.warn('No se pudo obtener el pronóstico del INA', { error: error.message });
      return null;
    });
    const days = dailyCentralForecast(forecast?.rows ?? [], forecastNow);
    if (!days.length) {
      await sendMessage(chatId, 'El pronóstico del INA no está disponible en este momento.', MAIN_KEYBOARD);
      return;
    }
    const peakTime = new Intl.DateTimeFormat('es-AR', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'America/Argentina/Buenos_Aires',
    });
    const rows = days.map((row) => (
      `• ${peakTime.format(parseDate(row.date))} ART — máx. esperado *${formatLevel(row.value)} m* · mín. *${formatLevel(row.min)} m*`
    ));
    await sendMessage(chatId, [`🔭 *Pronóstico central del INA — ${STATION.name}*`, ...rows].join('\n'), MAIN_KEYBOARD);
  }

  async function commandHistorial(chatId, argument) {
    const days = historyRangeDays(argument);
    if (days === null) {
      await sendMessage(chatId, 'Elegí uno de estos rangos:\n/historial 24h\n/historial 7d\n/historial 30d', MAIN_KEYBOARD);
      return;
    }
    const rows = normalizeRows(await getHistory(days));
    if (!rows.length) {
      await sendMessage(chatId, 'El historial del INA no está disponible en este momento.', MAIN_KEYBOARD);
      return;
    }
    if (days > 1) {
      const ranges = dailyRanges(rows, days, { latest: true });
      await sendMessage(chatId, [
        `📈 *Historial de ${days} días — ${STATION.name}*`,
        ...ranges.map((row) => `• ${formatDate(row.date, { dateStyle: 'short', timeStyle: null })}: mín. *${formatLevel(row.min)} m* · máx. *${formatLevel(row.max)} m*`),
      ].join('\n'), MAIN_KEYBOARD);
      return;
    }
    await sendMessage(chatId, [
      `📈 *Últimas 24 horas — ${STATION.name}*`,
      ...rows.slice(-8).map((row) => `• ${formatDate(row.date)}: *${formatLevel(row.value)} m*`),
    ].join('\n'), MAIN_KEYBOARD);
  }

  async function commandResumen(chatId, argument) {
    const data = await repository.getChat(chatId);
    if (!data?.joinedAt) {
      await sendMessage(chatId, 'Primero enviá /start para configurar el resumen diario.', MAIN_KEYBOARD);
      return;
    }
    const action = argument.trim().toLowerCase();
    if (!action) {
      await sendMessage(chatId, data.dailySummary
        ? '🌅 Tu resumen diario está *activo* y llega a las *08:00 ART*.'
        : '🌅 Tu resumen diario está *pausado*.\nPodés activarlo con /resumen activar.', MAIN_KEYBOARD);
      return;
    }
    if (action === 'activar') {
      await repository.setDailySummary(chatId, true);
      await sendMessage(chatId, '✅ Vas a recibir el resumen diario a las *08:00 ART*.', MAIN_KEYBOARD);
      return;
    }
    if (action === 'pausar' || action === 'desactivar') {
      await repository.setDailySummary(chatId, false);
      await sendMessage(chatId, '⏸️ El resumen diario quedó pausado. Tus alertas por altura no cambian.', MAIN_KEYBOARD);
      return;
    }
    await sendMessage(chatId, 'Usá /resumen activar o /resumen pausar.', MAIN_KEYBOARD);
  }

  async function commandAvisos(chatId, argument) {
    const data = await repository.getChat(chatId);
    if (!data?.joinedAt) {
      await sendMessage(chatId, 'Primero enviá /start para configurar tus avisos.', MAIN_KEYBOARD);
      return;
    }
    let preferences = normalizeAlertPreferences(data.alertPreferences);
    const normalizedArgument = argument.trim().toLowerCase();
    if (normalizedArgument) {
      const key = ALERT_PREFERENCE_TYPES[normalizedArgument]
        ?? (Object.hasOwn(preferences, normalizedArgument) ? normalizedArgument : null);
      if (!key) {
        await sendMessage(chatId, 'Usá /avisos y elegí una opción con los botones.', alertPreferencesKeyboard(preferences));
        return;
      }
      preferences = await repository.setAlertPreference(chatId, key, !preferences[key]);
    }
    await sendMessage(chatId, alertPreferencesText(preferences, data.active), alertPreferencesKeyboard(preferences));
  }

  async function processCommand(chatId, chat, text) {
    const { command, argument } = normalizeCommand(text);
    const isStart = command === '/start';
    await repository.touchChat(chat, command, { isStart });
    if (isStart) {
      await configureCommands(COMMANDS);
      await sendMessage(chatId, HELP_TEXT, MAIN_KEYBOARD);
      return;
    }
    switch (command) {
      case '/ayuda':
      case '/help':
        await sendMessage(chatId, HELP_TEXT, MAIN_KEYBOARD);
        break;
      case '/estado':
      case '/nivel':
        await commandEstado(chatId);
        break;
      case '/maximo':
        await commandMaximo(chatId, argument);
        break;
      case '/pronostico':
        await commandPronostico(chatId);
        break;
      case '/historial':
        await commandHistorial(chatId, argument);
        break;
      case '/avisos':
        await commandAvisos(chatId, argument);
        break;
      case '/resumen':
        await commandResumen(chatId, argument);
        break;
      case '/pausar':
        await repository.setActive(chatId, false);
        await sendMessage(chatId, '⏸️ Tus alertas automáticas quedaron pausadas. Podés reactivarlas con /activar.', MAIN_KEYBOARD);
        break;
      case '/activar':
        await repository.setActive(chatId, true);
        await sendMessage(chatId, '▶️ Tus alertas automáticas están activas.', MAIN_KEYBOARD);
        break;
      default:
        await sendMessage(chatId, `No reconocí ese comando.\n\n${HELP_TEXT}`, MAIN_KEYBOARD);
    }
  }

  async function processUpdate(update) {
    const callback = update?.callback_query;
    const message = callback?.message ?? update?.message;
    const chatId = message?.chat?.id;
    const chat = callback?.from ?? message?.from;
    let text = message?.text?.trim();
    if (callback?.data?.startsWith('cmd:')) text = `/${callback.data.slice(4)}`;
    if (callback?.data?.startsWith('notice:')) text = `/avisos ${callback.data.slice(7)}`;
    if (!chatId || !chat || !text) return { processed: false };
    if (callback?.id) {
      await answerCallbackQuery(callback.id).catch((error) => {
        logger.warn('No se pudo confirmar el botón', { error: error.message });
      });
    }
    try {
      await processCommand(chatId, chat, text);
      logger.info('Comando Telegram procesado', {
        chatId: String(chatId),
        command: normalizeCommand(text).command,
        updateId: update.update_id,
      });
      return { processed: true, ok: true };
    } catch (error) {
      logger.error('Falló un comando Telegram', {
        chatId: String(chatId),
        command: normalizeCommand(text).command,
        error: error.message,
      });
      await sendMessage(chatId, 'No pude completar la consulta en este momento. Probá nuevamente en unos minutos.', MAIN_KEYBOARD).catch(() => {});
      return { processed: true, ok: false, error };
    }
  }

  async function checkRiver(currentOverride = null, alertContext = {}) {
    const startedAt = now();
    let chatsProcessed = 0;
    let alertsSent = 0;
    let errors = 0;
    try {
      const current = currentOverride ?? await getCurrentObservation();
      const isNewObservation = alertContext.isNewObservation ?? true;
      if (!isNewObservation) {
        const status = {
          ok: true,
          level: current.value,
          observedAt: current.date,
          chatsProcessed: 0,
          alertsSent: 0,
          errors: 0,
          durationMs: now() - startedAt,
        };
        await repository.setSystemStatus(status);
        logger.info('Revisión horaria sin nueva medición', { observedAt: current.date });
        return status;
      }
      const chats = await repository.listActiveChats();
      for (const chat of chats) {
        chatsProcessed += 1;
        const transition = evaluateAlertTransition({
          current,
          threshold: Number(chat.threshold),
          preferences: chat.alertPreferences,
          previousState: alertStateFromChat(chat),
          velocity: alertContext.detection,
          statistics: alertContext.statistics,
          isNewObservation,
        });
        if (!transition.processed) continue;
        try {
          if (!transition.events.length) {
            await repository.saveAlertState(chat.chatId, transition.state);
            continue;
          }
          await sendMessage(chat.chatId, buildAlertMessage(chat, current, transition.events), MAIN_KEYBOARD);
          await repository.recordAlertsSent(chat, current, transition.state, transition.events, now());
          alertsSent += 1;
        } catch (error) {
          errors += 1;
          logger.error('Falló una alerta Telegram', { chatId: String(chat.id), error: error.message });
        }
      }
      const status = {
        ok: true,
        level: current.value,
        observedAt: current.date,
        chatsProcessed,
        alertsSent,
        errors,
        durationMs: now() - startedAt,
      };
      await repository.setSystemStatus(status);
      logger.info('Revisión horaria completada', { chatsProcessed, alertsSent, errors });
      return status;
    } catch (error) {
      await repository.setSystemStatus({
        ok: false,
        error: error.message,
        durationMs: now() - startedAt,
      });
      logger.error('Falló la revisión horaria', { error: error.message });
      throw error;
    }
  }

  async function sendDailySummaries({ current, dateKey, velocityData }) {
    const chats = await repository.listDailySummaryChats();
    let sent = 0;
    let skipped = 0;
    let errors = 0;
    for (const chat of chats) {
      const claimed = await repository.claimDailySummary(chat.chatId, dateKey);
      if (!claimed) {
        skipped += 1;
        continue;
      }
      const velocity = velocityData?.statistics?.sufficient ? velocityData.current : null;
      const classification = classifySpeed(velocity?.speedMetersPerHour, velocityData?.statistics);
      const trend = classification.code === 'insufficient' || velocity?.code === 'insufficient'
        ? 'Tendencia estadística: datos insuficientes.'
        : `Tendencia: *${classification.label}* (${formatSigned(velocity.speedMetersPerHour)} m/h; ${formatSigned(velocity.speedCentimetersPerHour, 1)} cm/h).`;
      try {
        await sendMessage(chat.chatId, [
          `🌅 *Resumen diario de las 08:00 — ${STATION.name}*`,
          `${STATION.river}: *${formatLevel(current.value)} m*`,
          `Medición: ${formatDate(current.date)} ART`,
          trend,
          `Tu altura máxima: *${formatLevel(chat.threshold)} m*`,
          'Niveles oficiales: alerta 3,00 m · evacuación 3,50 m.',
          '',
          '_El indicador de velocidad es una estimación estadística de Río en Alerta, no una alerta oficial._',
          `📊 ${WEB_URL}`,
        ].join('\n'), MAIN_KEYBOARD);
        sent += 1;
      } catch (error) {
        errors += 1;
        logger.error('Falló un resumen diario', { chatId: String(chat.id), error: error.message });
      }
    }
    logger.info('Resumen diario completado', { chats: chats.length, sent, skipped, errors });
    return { chats: chats.length, sent, skipped, errors };
  }

  return { checkRiver, processCommand, processUpdate, sendDailySummaries };
}

module.exports = {
  ALERT_PREFERENCE_LABELS,
  COMMANDS,
  HELP_TEXT,
  MAIN_KEYBOARD,
  alertPreferencesKeyboard,
  alertPreferencesText,
  buildAlertMessage,
  createBotCore,
  formatDate,
  formatLevel,
};
