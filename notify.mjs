// Notifications to the APM, with no account or API key:
//   - Push through ntfy.sh: open https://ntfy.sh/<topic> in a browser (or
//     subscribe to the topic in the free ntfy app) to get pop-ups.
//   - Email through FormSubmit.co: it emails REPORT_EMAIL_TO. The very first
//     message makes FormSubmit send an "Activate Form" email; after that one
//     click, every notification arrives by email too.
// Settings (environment variables, kept out of the code):
//   NTFY_TOPIC       the ntfy.sh channel. Anyone who knows it can read it, so
//                    use a long random name. Unset: no notifications.
//   REPORT_EMAIL_TO  where the email copy goes. Unset: push only.

const TOPIC = process.env.NTFY_TOPIC || "";
const EMAIL = process.env.REPORT_EMAIL_TO || "";
const SERVER = process.env.NTFY_SERVER || "https://ntfy.sh";
export const SITE = process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");

/**
 * Send one notification. `image` ({buf, type}) is sent as a second message with
 * the file attached (ntfy.sh keeps attachments for a few hours).
 * Returns {status: "sent" | "off" | "failed (...)"}; never throws.
 */
export async function notify({ title, message, click, tags = [], priority = 3, email = true, image = null }) {
  const at = new Date().toISOString();
  if (!TOPIC || TOPIC === "off") return { status: "off", at };
  try {
    const res = await fetch(SERVER, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: TOPIC,
        title: title.slice(0, 250),
        message: message.slice(0, 3900),
        tags,
        priority,
        markdown: true,
        ...(click ? { click } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
    const mail = email && EMAIL ? await sendEmail(title, message, click) : null;
    if (!res.ok) return { status: `failed (HTTP ${res.status}: ${(await res.text()).slice(0, 200)})`, email: mail, at };
    if (image) {
      await fetch(`${SERVER}/${TOPIC}`, {
        method: "PUT",
        headers: { Filename: `screenshot.${image.type.split("/")[1].replace("jpeg", "jpg")}`, Title: "Screenshot for the report above", Tags: "frame_with_picture" },
        body: image.buf,
        signal: AbortSignal.timeout(20000),
      }).catch(() => {});
    }
    return { status: "sent", email: mail, at };
  } catch (e) {
    return { status: `failed (${e.message})`, at };
  }
}

// FormSubmit ties activation to the address and the site, so always send the site as the referrer.
async function sendEmail(title, message, click) {
  try {
    const res = await fetch(`https://formsubmit.co/ajax/${encodeURIComponent(EMAIL)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Origin: SITE, Referer: `${SITE}/` },
      body: JSON.stringify({
        _subject: title.slice(0, 200),
        _template: "box",
        _captcha: "false",
        Message: message.replaceAll("**", ""),
        ...(click ? { Open: click } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    if (String(body.success) === "true") return "sent";
    return /activ/i.test(body.message ?? "") ? "waiting for activation" : `failed (${body.message ?? res.status})`;
  } catch (e) {
    return `failed (${e.message})`;
  }
}

export const subscribeUrl = () => `${SERVER}/${TOPIC}`;
