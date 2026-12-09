import { useId, useRef, useState, type DragEvent } from 'react'
import { FileSpreadsheet, FileUp } from 'lucide-react'

interface FileDropZoneProps {
  /** The accepted file, or null. The parent validates; this only displays it. */
  file: File | null
  /** Called with the picked or dropped file, or null when the picker is emptied. */
  onSelect: (file: File | null) => void
  accept: string
  /** Format and size rules, shown inside the zone and read as its description. */
  hint: string
  /** Human size of a file ("12 KB"). */
  formatSize: (bytes: number) => string
  /** FormField injects these onto the control: they belong on the real input. */
  id?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/**
 * Statement file picker: a styled drop zone around the REAL file input.
 *
 * The input is not hidden from the page. It is stretched over the zone with no
 * paint of its own, so a click, Enter or Space anywhere on it opens the system
 * picker, a file dragged onto it is taken by the browser, a screen reader finds
 * a labelled file control (the label comes from FormField), and Tab lands on it
 * with the zone drawing the focus ring. There is no click handler on a div.
 *
 * "Trocar arquivo" is an ordinary button sitting above the input, so the action
 * has its own name instead of hiding behind the whole surface.
 */
export default function FileDropZone({
  file,
  onSelect,
  accept,
  hint,
  formatSize,
  id,
  'aria-invalid': ariaInvalid,
  'aria-describedby': describedBy,
}: FileDropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const uid = useId()
  const hintId = `${uid}-hint`
  const infoId = `${uid}-info`

  function handleDrag(event: DragEvent<HTMLDivElement>) {
    // Only files light the zone up; dragging selected text across it does not.
    if (!event.dataTransfer.types.includes('Files')) {
      return
    }
    event.preventDefault()
    setDragging(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    // Moving between the zone's own children also fires dragleave.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false)
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    const dropped = event.dataTransfer.files[0] ?? null
    if (!dropped) {
      return
    }
    // The parent's state is the source of truth for the file, so the input is
    // left empty: picking the same file again must still fire a change.
    onSelect(dropped)
    if (inputRef.current) {
      inputRef.current.value = ''
    }
  }

  const extension = file ? (file.name.split('.').pop() ?? '').toUpperCase() : ''
  const className = [
    'si-drop',
    dragging ? 'is-dragging' : '',
    file ? 'has-file' : '',
    ariaInvalid ? 'is-invalid' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={className}
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        id={id}
        className="si-drop-input"
        type="file"
        accept={accept}
        aria-invalid={ariaInvalid}
        aria-describedby={[describedBy, hintId, file ? infoId : null].filter(Boolean).join(' ')}
        onChange={(event) => {
          const input = event.target
          onSelect(input.files?.[0] ?? null)
          // The chosen file lives in the parent's state. Emptying the input
          // means a rejected file can be picked again and still fire a change.
          input.value = ''
        }}
      />

      <span className="si-drop-icon" aria-hidden="true">
        {file ? <FileSpreadsheet size={24} /> : <FileUp size={24} />}
      </span>

      <div className="si-drop-body" aria-live="polite">
        {dragging ? (
          <span className="si-drop-title">Solte o arquivo para selecioná-lo</span>
        ) : file ? (
          <>
            <span className="si-drop-title si-drop-name" title={file.name}>
              {file.name}
            </span>
            <span id={infoId} className="si-drop-meta">
              {extension} · {formatSize(file.size)}
            </span>
          </>
        ) : (
          <span className="si-drop-title">
            Arraste o extrato aqui ou <span className="si-drop-link">escolha um arquivo</span>
          </span>
        )}
        <span id={hintId} className="si-drop-hint">
          {hint}
        </span>
      </div>

      {file && (
        <button
          type="button"
          className="btn btn-secondary si-drop-change"
          onClick={() => inputRef.current?.click()}
        >
          Trocar arquivo
        </button>
      )}
    </div>
  )
}
