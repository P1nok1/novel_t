import nodemailer from "nodemailer";

let cachedTransporter = null;
let usingEthereal = false;

function hasSmtpConfig() {
    return Boolean(
        process.env.SMTP_HOST &&
        process.env.SMTP_USER &&
        process.env.SMTP_PASS
    );
}

async function getTransporter() {
    if (cachedTransporter) return cachedTransporter;

    if (hasSmtpConfig()) {
        const port = Number(process.env.SMTP_PORT || 587);
        const secure = process.env.SMTP_SECURE
            ? process.env.SMTP_SECURE === "true"
            : port === 465;

        cachedTransporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port,
            secure,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS,
            },
        });
        usingEthereal = false;
        return cachedTransporter;
    }

    if (process.env.NODE_ENV !== "production") {
        const testAccount = await nodemailer.createTestAccount();
        cachedTransporter = nodemailer.createTransport({
            host: testAccount.smtp.host,
            port: testAccount.smtp.port,
            secure: testAccount.smtp.secure,
            auth: {
                user: testAccount.user,
                pass: testAccount.pass,
            },
        });
        usingEthereal = true;
        return cachedTransporter;
    }

    throw new Error("SMTP is not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS in .env.");
}

export async function sendPasswordResetEmail({ to, resetUrl }) {
    const from = process.env.SMTP_FROM || `"Novel Workspace" <${process.env.SMTP_USER || "no-reply@novelworkspace.local"}>`;

    try {
        const transporter = await getTransporter();
        const info = await transporter.sendMail({
            from,
            to,
            subject: "Reset your Novel Workspace password",
            text: [
                "You requested a password reset for your Novel Workspace account.",
                "",
                `Reset your password here (valid for 30 minutes): ${resetUrl}`,
                "",
                "If you did not request this, you can safely ignore this email."
            ].join("\n"),
            html: `
                <div style="font-family: Inter, Segoe UI, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 28px; background: #071b33; color: #e2f4fc; border-radius: 16px;">
                    <h2 style="margin: 0 0 12px; color: #ffffff;">Reset Your Password</h2>
                    <p style="margin: 0 0 20px; line-height: 1.6; color: #cbd5e1;">
                        We received a request to reset your Novel Workspace password. Click the button below to choose a new one. This link expires in <strong>30 minutes</strong>.
                    </p>
                    <a href="${resetUrl}" style="display: inline-block; padding: 13px 26px; border-radius: 999px; background: #14e8e2; color: #05263a; font-weight: 700; text-decoration: none;">
                        Reset Password
                    </a>
                    <p style="margin: 22px 0 0; font-size: 12px; color: #94a3b8; word-break: break-all;">
                        Or copy this link: ${resetUrl}
                    </p>
                    <p style="margin: 14px 0 0; font-size: 12px; color: #64748b;">
                        If you didn't request this, you can safely ignore this email.
                    </p>
                </div>
            `,
        });

        if (usingEthereal) {
            const previewUrl = nodemailer.getTestMessageUrl(info);
            console.log(`[Password Reset - Ethereal Preview] ${to}: ${previewUrl}`);
            console.log(`[Password Reset - Direct Link] ${resetUrl}`);
        }
        return info;
    } catch (err) {
        console.error("Email send failed:", err.message);
        if (process.env.NODE_ENV !== "production") {
            console.log(`[Password Reset - Fallback Link] ${to}: ${resetUrl}`);
            return null;
        }
        throw err;
    }
}
