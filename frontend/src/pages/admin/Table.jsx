export default function Table({ columns, rows, onRowClick }) {
  if (rows.length === 0) return <p className="admin-muted">Nothing found.</p>;
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead><tr>{columns.map(([name]) => <th key={name}>{name}</th>)}</tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className={onRowClick ? "is-clickable" : undefined}
              onClick={onRowClick && (() => onRowClick(row))}>
              {columns.map(([name, cell]) => <td key={name}>{cell(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
