import { describe, expect, it } from 'vitest';
import { dayShort, deviceLabel, lastNDays, refererHost, spDayKey } from '../src/lib/cloak-view';
import { cloakCodeLabel } from '../src/lib/words';

describe('visão dos cliques do cloaker', () => {
  it('reconhece o aparelho pelo navegador', () => {
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148')).toBe('Celular');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36')).toBe('Celular');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120')).toBe('Computador');
    expect(deviceLabel('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('Tablet');
    expect(deviceLabel(null)).toBe('—');
  });

  it('mostra só o endereço de origem, sem caminho nem www', () => {
    expect(refererHost('https://www.facebook.com/ads/library/?id=1')).toBe('facebook.com');
    expect(refererHost('https://google.com/search?q=x')).toBe('google.com');
    expect(refererHost('')).toBe('—');
    expect(refererHost('não é link')).toBe('não é link');
  });

  it('agrupa os dias no horário de Brasília', () => {
    // 02:30 UTC de 2/jan ainda é 23:30 de 1/jan em Brasília (UTC-3)
    expect(spDayKey(Date.parse('2027-01-02T02:30:00Z'))).toBe('2027-01-01');
    expect(spDayKey(Date.parse('2027-01-02T03:30:00Z'))).toBe('2027-01-02');
    expect(lastNDays(3, Date.parse('2027-01-02T15:00:00Z'))).toEqual(['2026-12-31', '2027-01-01', '2027-01-02']);
    expect(dayShort('2027-01-02')).toBe('02/01');
  });

  it('traduz os motivos do cloaker e mantém códigos novos visíveis', () => {
    expect(cloakCodeLabel('reviewer_ua')).toMatch(/revisor/);
    expect(cloakCodeLabel('default')).toMatch(/Cliente comum/);
    expect(cloakCodeLabel('codigo_novo')).toBe('codigo_novo');
    expect(cloakCodeLabel(null)).toBe('—');
  });
});
