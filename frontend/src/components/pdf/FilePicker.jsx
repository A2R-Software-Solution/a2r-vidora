export default function FilePicker({ label, onFile, disabled }) {
  return <label className={`pdf-drop${disabled ? " pdf-drop--off" : ""}`}
    onDragOver={(event) => event.preventDefault()}
    onDrop={(event) => { event.preventDefault(); if (!disabled && event.dataTransfer.files[0]) onFile(event.dataTransfer.files[0]); }}>
    <input type="file" accept="application/pdf,.pdf" disabled={disabled}
      // Cleared, so that choosing the same file again also counts.
      onChange={(event) => { const [file] = event.target.files; event.target.value = ""; if (file) onFile(file); }} />
    <span className="pdf-drop-title">{label}</span>
    <span className="dl-hint">Click to choose, or drop the file here</span>
  </label>;
}
