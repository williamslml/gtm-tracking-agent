import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadFirstMessageDraft,
  saveFirstMessageDraft,
  clearFirstMessageDraft,
  isEmptyFirstMessageDraft,
  type FirstMessageDraft,
} from './chat-first-message-draft';

function draft(overrides: Partial<FirstMessageDraft> = {}): FirstMessageDraft {
  return {
    selectedEventId: '',
    description: '',
    locationReference: '',
    pages: [''],
    repeatsAcrossPages: false,
    checkedParams: {},
    fixedValues: {},
    interactionType: '',
    ...overrides,
  };
}

beforeEach(() => {
  sessionStorage.clear();
});

describe('loadFirstMessageDraft / saveFirstMessageDraft', () => {
  it('sin nada guardado, devuelve null', () => {
    expect(loadFirstMessageDraft()).toBeNull();
  });

  it('guarda y recupera el borrador tal cual', () => {
    const d = draft({ description: 'El botón Comprar', pages: ['ejemplo.com/'] });
    saveFirstMessageDraft(d);
    expect(loadFirstMessageDraft()).toEqual(d);
  });

  it('un JSON corrupto en sessionStorage se trata como "sin borrador", no como error', () => {
    sessionStorage.setItem('chat-first-message-draft', '{no es json válido');
    expect(loadFirstMessageDraft()).toBeNull();
  });
});

describe('clearFirstMessageDraft', () => {
  it('borra lo guardado', () => {
    saveFirstMessageDraft(draft({ description: 'algo' }));
    clearFirstMessageDraft();
    expect(loadFirstMessageDraft()).toBeNull();
  });
});

describe('isEmptyFirstMessageDraft', () => {
  it('un borrador recién creado (todo en default) es vacío', () => {
    expect(isEmptyFirstMessageDraft(draft())).toBe(true);
  });

  it('con descripción, ya no es vacío', () => {
    expect(isEmptyFirstMessageDraft(draft({ description: 'El botón Comprar' }))).toBe(false);
  });

  it('con solo espacios en los campos de texto, sigue siendo vacío', () => {
    expect(isEmptyFirstMessageDraft(draft({ description: '   ', locationReference: '  ', pages: ['  ', ''] }))).toBe(true);
  });

  it('con un parámetro tildado, ya no es vacío', () => {
    expect(isEmptyFirstMessageDraft(draft({ checkedParams: { 'p-1': true } }))).toBe(false);
  });

  it('con repeatsAcrossPages en true, ya no es vacío', () => {
    expect(isEmptyFirstMessageDraft(draft({ repeatsAcrossPages: true }))).toBe(false);
  });

  it('con solo el tipo de elemento del chip, ya no es vacío (hace falta para la oración activa)', () => {
    expect(isEmptyFirstMessageDraft(draft({ elementKind: 'boton' }))).toBe(false);
  });

  it('sin tipo de elemento (borrador viejo) sigue funcionando', () => {
    const legacy = draft({ description: 'El botón Comprar' });
    delete legacy.elementKind;
    expect(isEmptyFirstMessageDraft(legacy)).toBe(false);
  });
});
