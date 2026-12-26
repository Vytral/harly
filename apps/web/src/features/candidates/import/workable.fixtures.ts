/**
 * Synthetic Workable payloads in the documented shapes:
 * https://workable.readme.io/reference/job-candidates-show (GET /candidates/:id)
 * https://workable.readme.io/reference/job-candidates-index (list and paging.next)
 */
export const candidate = {
  id: "108d1748",
  name: "Cindy Example",
  firstname: "Cindy",
  lastname: "Example",
  headline: "Operations Manager",
  stage: "Applied",
  address: "332 Example Roads, Colorado, USA",
  phone: "(785)555-0100",
  email: "cindy@example.com",
  summary: "Synthetic profile.",
  education_entries: [
    { id: "3fcbeee1", degree: "B.A.", school: "Example University", field_of_study: null, start_date: "2001-01-01", end_date: "2005-01-01" },
  ],
  experience_entries: [
    { id: "3fdbfd0e", title: "Assistant", summary: "<ul><li>Managed suppliers.</li><li>Kept records.</li></ul>", start_date: "2013-01-01", end_date: null, company: "Example Co", industry: null, current: true },
  ],
  skills: [{ name: "Administration" }, { name: "Budgeting" }],
  social_profiles: [
    { type: "twitter", name: "Twitter", username: "cindy", url: "http://www.twitter.com/cindy_example" },
    { type: "linkedin", name: "LinkedIn", url: "http://www.linkedin.com/in/cindy_example" },
  ],
  tags: [],
  location: { location_str: "Los Angeles, California", country: "USA", country_code: "US", city: "Los Angeles" },
};

export const show = (record: unknown) => ({ candidate: record });

export const list = (ids: string[], next?: string) => ({
  candidates: ids.map((id) => ({ id, name: "Listed Person", email: `${id}@example.com` })),
  paging: next ? { next } : {},
});
