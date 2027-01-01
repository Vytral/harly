import { describe, expect, it } from "vitest";

import { lintQuestion, type QuestionWarningCode } from "./question-lint";

const DELICATE: Array<[string, QuestionWarningCode]> = [
  ["How old are you?", "age"],
  ["Do you have kids?", "family"],
  ["Have you had many sick days?", "health"],
  ["Where are you originally from?", "nationality"],
  ["¿Cuántos años tienes?", "age"],
  ["¿Tienes hijos?", "family"],
  ["¿Has tenido alguna enfermedad grave?", "health"],
  ["¿De dónde eres?", "nationality"],
  ["Wie alt bist du?", "age"],
  ["Hast du Kinder?", "family"],
  ["Warst du oft krank?", "health"],
  ["Woher kommst du eigentlich?", "nationality"],
  ["Quel âge avez-vous ?", "age"],
  ["Avez-vous des enfants ?", "family"],
  ["Avez-vous eu une maladie ?", "health"],
  ["D’où venez-vous ?", "nationality"],
  ["Hoe oud ben je?", "age"],
  ["Heb je een kinderwens?", "family"],
  ["Ben je vaak ziek?", "health"],
  ["Waar kom je oorspronkelijk vandaan?", "nationality"],
  ["Quantos anos você tem?", "age"],
  ["Você tem filhos?", "family"],
  ["Já teve alguma doença?", "health"],
  ["De onde você é?", "nationality"],
];

const ORDINARY = [
  "Tell me about a time you led a migration of a database.",
  "How do you manage a budget?",
  "Cuéntame cómo haces programación en pareja.",
  "Wie gehst du vor, wenn man dir widerspricht?",
  "Comment gérez-vous un désaccord dans l'équipe ?",
  "Hoe pak je een storing aan?",
  "Como você organiza o seu trabalho?",
];

describe("lintQuestion", () => {
  it.each(DELICATE)("flags %s", (question, code) => {
    expect(lintQuestion(question)).toContain(code);
  });

  it.each(ORDINARY)("leaves %s alone", (question) => {
    expect(lintQuestion(question)).toEqual([]);
  });
});
