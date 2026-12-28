/**
 * Synthetic Harvest v3 payloads with the documented field names:
 * https://harvestdocs.greenhouse.io/reference/get_v3-candidates
 * /get_v3-candidate-employments, /get_v3-candidate-educations,
 * /get_v3-custom-field-options and /get_v3-attachments
 */
export const candidate = {
  id: 4001,
  created_at: "2024-01-15T10:30:00.000Z",
  updated_at: "2024-01-16T10:30:00.000Z",
  first_name: "Ada",
  last_name: "Example",
  preferred_name: null,
  company: "Example Co",
  title: "Engineer",
  private: false,
  can_email: true,
  tags: ["Referral", "Mathematics"],
  phone_numbers: [{ value: "+1 555 0100", type: "mobile" }],
  addresses: [{ value: "Santiago, Chile", type: "home" }],
  email_addresses: [{ value: "ada@example.com", type: "personal" }],
  website_addresses: [{ value: "https://ada.example.com", type: "personal" }],
  social_media_addresses: [{ value: "https://www.linkedin.com/in/ada-example" }],
};

export const employment = {
  id: 51,
  candidate_id: 4001,
  company_name: "Example Co",
  title: "Engineer",
  start_date: "2020-03-01",
  end_date: null,
  latest: true,
};

export const education = {
  id: 61,
  candidate_id: 4001,
  school_name_custom_field_option_id: 701,
  degree_custom_field_option_id: 702,
  discipline_custom_field_option_id: null,
  start_at: "2014-03-01T00:00:00.000Z",
  end_at: null,
  latest: true,
  start_date_year: 2014,
  start_date_month: 3,
  end_date_year: 2018,
  end_date_month: 12,
};

export const options = [
  { id: 701, custom_field_id: 7, name: "Example University" },
  { id: 702, custom_field_id: 8, name: "BSc" },
];

export const attachment = (id: number, createdAt: string, url: string) => ({
  id,
  created_at: createdAt,
  application_id: 9001,
  candidate_id: 4001,
  type: "resume",
  filename: "cv.pdf",
  url,
});
