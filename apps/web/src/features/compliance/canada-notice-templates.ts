import type { NoticeKind } from "./config";
import type { CanadianProvince } from "./canada";

/**
 * Editable notice templates for Canadian jurisdictions.
 *
 * They are starting points drafted from the provisions cited in `canada.ts`,
 * not legal advice: the workspace edits them before they show, and counsel
 * should read them. French text is provided for Québec, where an employer's
 * postings and forms must be in French (Charter of the French language, s. 41).
 */

export type NoticeLanguage = "en" | "fr";
export type CanadaTemplateJurisdiction = "CA" | CanadianProvince;

type Template = Partial<Record<NoticeLanguage, string>>;

const PAY_HISTORY_EN =
  "We do not ask applicants about their pay history, and we do not use pay history in setting pay.";

const ACCOMMODATION_ON_EN =
  "{company} is committed to accessibility and to accommodating applicants with disabilities in every part of our recruitment process. If you are selected to take part in an assessment or selection process, we will tell you that accommodation is available on request for the materials or processes we use, and we will consult with you to provide a suitable accommodation. To ask for accommodation at any stage, reply to the confirmation email and let us know.";

const ACCOMMODATION_FR =
  "{company} s’engage à l’accessibilité et à l’adaptation de son processus de recrutement pour les personnes ayant un handicap. Si vous êtes sélectionné pour participer à une évaluation ou à une étape de sélection, nous vous indiquerons que des mesures d’adaptation sont offertes sur demande pour les documents ou les processus utilisés, et nous vous consulterons pour convenir d’une mesure adaptée. Pour demander une mesure d’adaptation à n’importe quelle étape, répondez au courriel de confirmation.";

export const CANADA_NOTICE_TEMPLATES: Partial<Record<NoticeKind, Partial<Record<CanadaTemplateJurisdiction, Template>>>> = {
  payTransparency: {
    ON: {
      en: "The pay range shown for this role is {company}’s reasonable expectation of pay for the position at the time of posting.",
    },
    BC: {
      en: `The pay range shown for this role is {company}’s reasonable expectation of pay at the time of posting. ${PAY_HISTORY_EN}`,
    },
    PE: {
      en: `The pay range shown for this role is the expected pay for the position. ${PAY_HISTORY_EN}`,
    },
    NB: {
      en: `The pay range shown for this role is the expected pay for the position. ${PAY_HISTORY_EN}`,
    },
  },
  aiInHiring: {
    ON: {
      en: "{company} uses artificial intelligence to screen, assess or select applicants for this position, for example to compare an application with the job’s requirements. People review the results and make every hiring decision. If you need an accommodation or another way to be assessed, reply to the confirmation email and let us know.",
    },
    QC: {
      fr: "{company} peut utiliser des outils d’intelligence artificielle pour aider à examiner les candidatures à ce poste, par exemple pour comparer une candidature aux exigences du poste. Si une décision vous concernant était fondée exclusivement sur un traitement automatisé de vos renseignements personnels, nous vous en informerions au plus tard au moment de vous communiquer la décision. Sur demande, nous vous indiquerions les renseignements personnels utilisés, les raisons et les principaux facteurs et paramètres ayant mené à la décision, ainsi que votre droit de faire corriger ces renseignements, et vous pourriez présenter vos observations à un membre de notre personnel en mesure de réviser la décision.",
      en: "{company} may use artificial intelligence tools to help review applications for this position, for example to compare an application with the job’s requirements. If a decision about you were based exclusively on automated processing of your personal information, we would tell you no later than when we inform you of the decision. On request, we would tell you which personal information was used, the reasons and the principal factors and parameters that led to the decision, and your right to have that information corrected, and you could submit observations to a member of our staff who is in a position to review the decision.",
    },
  },
  accommodation: {
    ON: { en: ACCOMMODATION_ON_EN },
    QC: { fr: ACCOMMODATION_FR, en: ACCOMMODATION_ON_EN },
    CA: { en: ACCOMMODATION_ON_EN, fr: ACCOMMODATION_FR },
  },
  privacy: {
    CA: {
      en: "{company} collects the personal information you give us in this application to assess your application, to contact you about it and to keep records of our hiring process. We collect it from you through this form and the documents you attach. You can ask to see or correct your information, and you can withdraw your consent to its use, which may mean we can no longer consider your application. To make a request, reply to the confirmation email.",
      fr: "{company} recueille les renseignements personnels que vous fournissez dans cette candidature afin d’évaluer votre candidature, de communiquer avec vous à ce sujet et de conserver des dossiers de son processus d’embauche. Nous les recueillons auprès de vous au moyen de ce formulaire et des documents que vous joignez. Vous pouvez demander à consulter ou à faire corriger vos renseignements et vous pouvez retirer votre consentement à leur utilisation, ce qui pourrait nous empêcher de poursuivre l’examen de votre candidature. Pour faire une demande, répondez au courriel de confirmation.",
    },
    QC: {
      fr: "{company} recueille auprès de vous, au moyen de ce formulaire et des documents que vous joignez, les renseignements personnels nécessaires pour évaluer votre candidature, communiquer avec vous à ce sujet et conserver des dossiers de son processus d’embauche. Vous avez le droit d’accéder à ces renseignements et de les faire rectifier, et vous pouvez retirer votre consentement à leur communication ou à leur utilisation, ce qui pourrait nous empêcher de poursuivre l’examen de votre candidature. Vos renseignements peuvent être communiqués à des fournisseurs de services qui nous aident à mener notre recrutement, y compris à l’extérieur du Québec. Sur demande, nous vous indiquerons les renseignements recueillis, les catégories de personnes qui y ont accès au sein de l’entreprise, la durée de leur conservation et les coordonnées de la personne responsable de la protection des renseignements personnels. Pour faire une demande, répondez au courriel de confirmation.",
      en: "{company} collects from you, through this form and the documents you attach, the personal information needed to assess your application, to contact you about it and to keep records of our hiring process. You have the right to access and correct this information, and you may withdraw your consent to its communication or use, which may mean we can no longer consider your application. Your information may be communicated to service providers who help us run our recruitment, including outside Québec. On request, we will tell you what information we collected, which categories of people within the company have access to it, how long it will be kept and the contact details of the person in charge of the protection of personal information. To make a request, reply to the confirmation email.",
    },
  },
};

/** The notice kinds that have a Canadian template. */
export function canadianTemplateKinds(): NoticeKind[] {
  return Object.keys(CANADA_NOTICE_TEMPLATES) as NoticeKind[];
}

export type CanadaTemplateChoice = { value: string; jurisdiction: CanadaTemplateJurisdiction; language: NoticeLanguage };

/** The templates on offer for one notice kind, as `JURISDICTION:language` choices. */
export function canadianTemplateChoices(kind: NoticeKind): CanadaTemplateChoice[] {
  const byJurisdiction = CANADA_NOTICE_TEMPLATES[kind] ?? {};
  return (Object.keys(byJurisdiction) as CanadaTemplateJurisdiction[]).flatMap((jurisdiction) =>
    (["en", "fr"] as const)
      .filter((language) => Boolean(byJurisdiction[jurisdiction]?.[language]))
      .map((language) => ({ value: `${jurisdiction}:${language}`, jurisdiction, language })),
  );
}

/** The template text for a choice value, with the company name filled in, or null. */
export function canadianNoticeTemplate(kind: NoticeKind, choice: string, company: string): string | null {
  const [jurisdiction, language] = choice.split(":") as [CanadaTemplateJurisdiction, NoticeLanguage];
  const template = CANADA_NOTICE_TEMPLATES[kind]?.[jurisdiction]?.[language];
  if (!template) return null;
  return template.replaceAll("{company}", company.trim() || (language === "fr" ? "Notre entreprise" : "Our company"));
}
