import { useId } from "react";
import { CREDITS_MESSAGE } from "../../utils/videoInput";
import SiteLink from "../common/SiteLink";

// One slim line under the link bar while a file is picked: the rights
// confirmation before uploading, a reminder during it, and any error.
// The file itself is shown as a chip inside the bar (InputBox).
export default function UploadNotice({ file, rights, onRights, busy, error }) {
  const id = useId();
  if (!file && !error) return null;
  return (
    <div className="upload-notice">
      {file && !busy && (
        <label className="upload-rights" htmlFor={id}>
          <input id={id} type="checkbox" checked={rights} onChange={(event) => onRights(event.target.checked)} />
          <span>I own this file or have permission to analyse it (<SiteLink href="/terms">Terms</SiteLink>).</span>
        </label>
      )}
      {file && busy && <p className="upload-keep-open">Keep this tab open until the upload finishes.</p>}
      {error && <div className="analysis-status analysis-error" role="alert">
        {error}
        {error === CREDITS_MESSAGE && <> <SiteLink href="/pricing">See pricing</SiteLink></>}
      </div>}
    </div>
  );
}
