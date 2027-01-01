/**
 * Written after the rules stopped confirming mentions, and measured once.
 * Aimed at what rules still confirm: lists, levels, durations and degrees.
 */
import type { SupportCase } from "./support-cases";

export const FINAL_CASES: readonly SupportCase[] = [
  ["en", "supported", "sql", "SQL, Excel, Tableau"],
  ["en", "supported", "java5", "Java, 6 years"],
  ["en", "supported", "english", "English - fluent"],
  ["es", "supported", "german", "Alemán C1"],
  ["de", "supported", "java5", "7 Jahre Java"],
  ["fr", "supported", "bachelor", "Licence en informatique, Université Exemple"],
  ["nl", "supported", "react", "React, TypeScript, CSS"],
  ["pt", "supported", "english", "Inglês avançado e fluente"],
  ["en", "supported", "years3", "Receptionist, 2017 - 2022"],
  ["en", "supported", "master", "Master of Science, Example Institute"],

  ["en", "negated", "sql", "SQL", "Things I cannot do:\n- SQL"],
  ["en", "negated", "react", "React", "Out of my depth:\n- React"],
  ["en", "negated", "k8s", "Kubernetes", "Kubernetes? Never."],
  ["en", "negated", "java5", "0 years of Java"],
  ["en", "negated", "english", "English: not fluent"],
  ["de", "negated", "german", "Deutsch: leider nicht"],
  ["es", "negated", "python", "Python", "Carezco de: Python"],
  ["en", "hypothetical", "python", "Python", "Next goals:\n- Python"],
  ["en", "hypothetical", "java5", "5 years of Java by 2030"],
  ["en", "hypothetical", "master", "MSc applicant, Example Institute"],
  ["en", "hypothetical", "english", "Aiming for fluent English"],
  ["fr", "hypothetical", "bachelor", "Licence visée en 2027"],
  ["en", "irrelevant", "java5", "Requirement: 5 years Java"],
  ["en", "irrelevant", "english", "Fluent English desirable"],
  ["en", "irrelevant", "bachelor", "Bachelor party planner"],
  ["en", "irrelevant", "react", "React, adapt, overcome"],
  ["en", "irrelevant", "master", "Master electrician, 12 crews"],
  ["en", "duration", "java5", "Java, 2 years"],
  ["en", "duration", "nursing4", "Nurse, 2024 - present"],
  ["en", "partial", "python", "Python (beginner)"],
];
