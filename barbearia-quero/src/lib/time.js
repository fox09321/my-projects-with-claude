'use strict';

/**
 * Utilitários de data/hora.
 *
 * Datas de agendamento são guardadas como 'YYYY-MM-DD' + minutos desde 00:00,
 * sempre no horário de Brasília (fuso de Goiânia). Assim o servidor pode rodar
 * em UTC (comum em hospedagens) sem bagunçar os horários.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Data ('YYYY-MM-DD') e minutos do dia "agora" no fuso informado. */
function nowInZone(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  // Rejeita datas como 2026-02-31 (que o Date "corrige" para março).
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

/** '09:30' -> 570 */
function timeToMinutes(value) {
  const [, h, m] = TIME_RE.exec(value);
  return Number(h) * 60 + Number(m);
}

/** 570 -> '09:30' */
function minutesToTime(total) {
  const h = String(Math.floor(total / 60)).padStart(2, '0');
  const m = String(total % 60).padStart(2, '0');
  return `${h}:${m}`;
}

/** Soma dias a uma data 'YYYY-MM-DD' (aritmética em UTC, sem efeito de fuso). */
function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Dia da semana de 'YYYY-MM-DD': 0 = domingo ... 6 = sábado. */
function weekday(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Diferença em dias inteiros entre duas datas 'YYYY-MM-DD' (b - a). */
function daysBetween(a, b) {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

module.exports = {
  nowInZone,
  isValidDate,
  isValidTime,
  timeToMinutes,
  minutesToTime,
  addDays,
  weekday,
  daysBetween,
};
