import { usePdfLimits } from "../../hooks/usePdfLimits";
import SiteLink from "../common/SiteLink";

// Between the PDF pages. Chat appears once this account may use it.
export default function PdfTabs({ current }) {
  const chat = usePdfLimits()?.enabled || current === "chat";
  if (!chat) return null;
  return <nav className="pdf-tabs" aria-label="PDF tools">
    <SiteLink href="/pdf-editor" aria-current={current === "editor" ? "page" : undefined}>Edit PDF</SiteLink>
    <SiteLink href="/pdf-chat" aria-current={current === "chat" ? "page" : undefined}>Chat with PDF</SiteLink>
  </nav>;
}
