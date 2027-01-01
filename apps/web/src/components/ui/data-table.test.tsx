import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { BulkActionBar, DataTable, useSelection, type Column, type DataTableProps } from "./data-table";
import { render } from "./render-for-test";

type Row = { id: string; name: string };
const rows: Row[] = [
  { id: "1", name: "Synthetic One" },
  { id: "2", name: "Synthetic Two" },
];
const columns: Column<Row>[] = [
  { id: "name", header: "Name", cell: (row) => row.name, sortKey: "name" },
  { id: "when", header: "Applied", cell: () => "today", sortKey: "applied", priority: "lg", align: "end" },
];

function Table(props: Partial<DataTableProps<Row>>) {
  const selection = useSelection(rows.map((row) => row.id), { total: 214 });
  return (
    <DataTable
      label="Candidates"
      rows={rows}
      rowId={(row) => row.id}
      rowLabel={(row) => row.name}
      rowHref={(row) => `/dashboard/candidates/${row.id}` as never}
      columns={columns}
      selection={selection}
      sort={{ key: "name", dir: "asc" }}
      onSortChange={() => {}}
      empty={<p>Nothing here</p>}
      {...props}
    />
  );
}

describe("DataTable", () => {
  it("names the table and every checkbox, links the first column and states the sort", () => {
    const html = render(<Table />);
    expect(html).toContain('<table aria-label="Candidates"');
    expect(html).toContain('aria-label="Select all rows shown"');
    expect(html).toContain('aria-label="Select Synthetic Two"');
    expect(html).toContain('href="/dashboard/candidates/1"');
    expect(html.match(/aria-sort="ascending"/g)).toHaveLength(1);
    expect(html).toContain("hidden lg:table-cell");
    // 24 px target around a 16 px box.
    expect(html).toMatch(/<label class="[^"]*size-6/);
  });

  it("renders a mobile list in place of the table when given one", () => {
    const html = render(<Table renderMobileRow={(row) => <span>{row.name} mobile</span>} />);
    expect(html).toContain("max-sm:hidden");
    expect(html).toContain('<ul aria-label="Candidates"');
    expect(html).toContain("Synthetic One mobile");
  });

  it("shows the empty state, a busy skeleton or load more", () => {
    expect(render(<Table rows={[]} />)).toBe("<p>Nothing here</p>");
    const busy = render(<Table rows={[]} loading />);
    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain("Loading Candidates");
    const more = render(<Table loadMore={{ hasMore: true, loading: true, onLoadMore: () => {} }} />);
    expect(more).toContain('aria-disabled="true"');
    expect(more).toContain("2 rows shown");
    expect(more).toContain("Back to top");
  });
});

describe("BulkActionBar", () => {
  const bar = (active: boolean, capped = false) =>
    render(
      <BulkActionBar count={50} onClear={() => {}} selectAll={{ total: 1000, capped, active, onSelect: () => {} }}>
        x
      </BulkActionBar>,
    );

  it("offers to select everything that matches, then says it did", () => {
    expect(bar(false)).toContain("Select all 1,000 that match");
    expect(bar(false, true)).toContain("Select all 1,000+ that match");
    expect(bar(true)).toContain("All 1,000 matching selected");
    expect(bar(true)).not.toContain("that match");
  });

  it("is unchanged without selectAll", () => {
    const html = render(<BulkActionBar count={2} onClear={() => {}}>x</BulkActionBar>);
    expect(html).toContain("2 selected");
    expect(html).not.toContain("matching");
  });
});
