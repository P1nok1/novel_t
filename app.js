import express from 'express'
import { engine } from 'express-handlebars'
import session from "express-session"
import path from 'path'
import pool from './db.js'
import { sendPasswordResetEmail } from './mailer.js'
import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import dotenv from 'dotenv'
import { fileURLToPath } from 'url'

dotenv.config()


const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
function novelMarkdown(value) {
    const inline = (text) => escapeHtml(text)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/__([^_]+)__/g, "<u>$1</u>")
        .replace(/~~([^~]+)~~/g, "<s>$1</s>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>")
        .replace(/\n/g, "<br>");
    const lines = String(value ?? "").replace(/\r/g, "").split("\n");
    const output = [];
    let paragraph = [], listType = null, listItems = [];
    const flushParagraph = () => { if (paragraph.length) output.push(`<p>${inline(paragraph.join("\n"))}</p>`); paragraph = []; };
    const flushList = () => { if (listType) output.push(`<${listType}>${listItems.map((item) => `<li>${inline(item)}</li>`).join("")}</${listType}>`); listType = null; listItems = []; };
    for (const line of lines) {
        const heading = line.match(/^(#{1,3})\s+(.+)$/);
        const bullet = line.match(/^\s*[-*]\s+(.+)$/);
        const numbered = line.match(/^\s*\d+\.\s+(.+)$/);
        if (!line.trim()) { flushParagraph(); flushList(); continue; }
        if (heading) { flushParagraph(); flushList(); const level = heading[1].length; output.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue; }
        if (bullet || numbered) { flushParagraph(); const nextType = bullet ? "ul" : "ol"; if (listType !== nextType) flushList(); listType = nextType; listItems.push((bullet || numbered)[1]); continue; }
        if (/^>\s?/.test(line)) { flushParagraph(); flushList(); output.push(`<blockquote>${inline(line.replace(/^>\s?/, ""))}</blockquote>`); continue; }
        flushList(); paragraph.push(line);
    }
    flushParagraph(); flushList();
    return output.join("\n");
}

const app = express()
const port = process.env.PORT || 5701

app.disable("x-powered-by")
app.set("trust proxy", 1)

app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
});

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
app.engine('handlebars', engine({
    extname: '.handlebars',
    layoutsDir: path.join(__dirname, 'views/layouts'),
    partialsDir: [
        path.join(__dirname, 'views/admin'),
        path.join(__dirname, 'views/users'),
    ],
    defaultLayout: 'main',
    helpers: {
        eq: (a, b) => a == b,
        novelMarkdown,
        formatIndonesiaTime: (value) => {
            if (!value) return "";
            const date = new Date(value);
            if (Number.isNaN(date.getTime())) return String(value);
            return new Intl.DateTimeFormat("en-US", {
                timeZone: "Asia/Jakarta",
                day: "2-digit",
                month: "short",
                year: "numeric"
            }).format(date);
        }
    }
}))

app.set('view engine', 'handlebars')
app.set('views', path.join(__dirname, 'views'))

app.use(express.static(path.join(__dirname, 'public')))
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(express.json({ limit: "1mb" }));

app.use(
    session({
        name: process.env.SESSION_NAME || "app.sid",
        secret: process.env.SESSION_SECRET_KEY,
        resave: false,
        saveUninitialized: false,
        cookie: {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 1000 * 60 * 30
        }
    })
);

app.use(async (req, res, next) => {
    res.locals.user = req.session?.user || null;
    res.locals.unreadRepliesCount = 0;
    if (res.locals.user) {
        try {
            const [[replyRow]] = await pool.execute(
                `SELECT COUNT(*) AS cnt
                 FROM comments r
                 WHERE r.parent_id IS NOT NULL
                   AND r.user_id <> ?
                   AND r.is_removed = 0
                   AND NOT EXISTS (
                       SELECT 1 FROM reply_notification_reads rnr
                       WHERE rnr.user_id = ? AND rnr.reply_id = r.id
                   )`,
                [res.locals.user.id, res.locals.user.id]
            );
            const [[likeRow]] = await pool.execute(
                `SELECT COUNT(*) AS cnt
                 FROM comment_reactions cr
                 JOIN comments c ON c.id = cr.comment_id
                 WHERE c.user_id = ?
                   AND cr.user_id <> ?
                   AND cr.reaction = 'like'
                   AND cr.is_read = 0
                   AND c.is_removed = 0`,
                [res.locals.user.id, res.locals.user.id]
            );
            const [[reportRow]] = await pool.execute(
                `SELECT COUNT(*) AS cnt
                 FROM comment_reports crp
                 JOIN comments c ON c.id = crp.comment_id
                 WHERE c.user_id = ?
                   AND crp.user_id <> ?
                   AND crp.author_read = 0
                   AND c.is_removed = 0`,
                [res.locals.user.id, res.locals.user.id]
            );
            res.locals.unreadRepliesCount = Number(replyRow?.cnt || 0) + Number(likeRow?.cnt || 0) + Number(reportRow?.cnt || 0);
        } catch {
            res.locals.unreadRepliesCount = 0;
        }
    }
    next();
});

const authRateBuckets = new Map();
function authRateLimit(req, res, next) {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const windowMs = 15 * 60 * 1000;
    const entry = authRateBuckets.get(ip);
    if (!entry || now > entry.resetAt) {
        authRateBuckets.set(ip, { count: 1, resetAt: now + windowMs });
        return next();
    }
    entry.count += 1;
    if (entry.count > 25) {
        return res.status(429).send("Too many attempts. Please try again in 15 minutes.");
    }
    next();
}

function safeRedirectBack(req, fallback) {
    const referer = req.get("referer");
    if (!referer) return fallback;
    try {
        const parsed = new URL(referer);
        if (parsed.host === req.get("host")) {
            return parsed.pathname + parsed.search + parsed.hash;
        }
    } catch {
        // ignore invalid referer
    }
    return fallback;
}

function sanitizeImageUrl(raw) {
    const value = String(raw || "").trim();
    if (!value) return null;
    if (value.startsWith("/") && !value.startsWith("//")) return value;
    try {
        const parsed = new URL(value);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.toString();
    } catch {
        // invalid URL
    }
    return null;
}

function requireAuth(req, res, next) {
    if (!req.session || !req.session.user) {
        return res.redirect("/register")
    }

    next()
}

function checkRole(role) {
    return async (req, res, next) => {
        if (!req.session || !req.session.user) return res.redirect("/register");
        const allowedRoles = Array.isArray(role) ? role : [role];
        if (!allowedRoles.includes(req.session.user.role)) return res.status(403).send("Forbidden Access!");
        if (req.session.user.role === "user") {
            try {
                const [rows] = await pool.execute("SELECT is_active FROM users WHERE id = ?", [req.session.user.id]);
                if (!rows.length || !rows[0].is_active) {
                    return req.session.destroy(() => {
                        res.clearCookie(process.env.SESSION_NAME || "app.sid", {
                            path: "/",
                            httpOnly: true,
                            sameSite: "lax",
                            secure: process.env.NODE_ENV === "production",
                        });
                        return res.status(403).send("Akses akun ini dinonaktifkan. Hubungi admin.");
                    });
                }
            } catch (err) {
                return next(err);
            }
        }
        next();
    }
}


// bagian regis dan login


// 1. Root route
app.get("/", (req, res) => {
    res.render("home", { title: "Home" });
});
app.get("/index", (req, res) => {
    res.render("index", { title: "Novel Workspace" });
});
// 1. have a /home route
app.get("/home", requireAuth, (req, res) => {
    res.render("home", {
        title: "Home",
        user: req.session.user
    });
});
app.get("/about", (req, res) => {
    res.render("about", {
        title: "About",
        user: req.session?.user || null
    });
});
// 2. Login route
app.get("/login", (req, res) => {
    if (req.session?.user) {
        return res.redirect(req.session.user.role === "admin" ? "/admin" : "/home");
    }
    res.render("login", { title: "Login" });
});
// Handle Login POST
app.post("/login", authRateLimit, async (req, res, next) => {
    try {
        const username = String(req.body.username || "").trim();
        const password = String(req.body.password || "");
        if (!username || !password) {
            return res.status(400).send("Username and password are required.");
        }

        const [rows] = await pool.query(
            "SELECT * FROM users WHERE username = ? OR email = ? LIMIT 1",
            [username, username]
        );

        if (rows.length === 0) {
            return res.redirect("/register?not_registered=1");
        }

        const user = rows[0];
        if (user.role === "user" && !user.is_active) {
            return res.status(403).send("Akses akun ini dinonaktifkan. Hubungi admin.");
        }
        const validPass = await bcrypt.compare(password, user.password);

        if (!validPass) {
            return res.status(401).send("Username atau password salah!");
        }

        req.session.regenerate((err) => {
            if (err) return next(err);

            req.session.user = {
                id: user.id,
                username: user.username,
                role: user.role,
            };

            req.session.save((err) => {
                if (err) return next(err);

                if (user.role === 'admin') {
                    return res.redirect('/admin');
                } else {
                    return res.redirect('/home');
                }
            });
        });
    } catch (err) {
        next(err);
    }
});

app.get("/logout", (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            console.error("Logout error:", err);
        }
        res.clearCookie(process.env.SESSION_NAME || "app.sid", {
            path: "/",
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
        });
        res.redirect("/login");
    });
});


// 2b. Forgot & Reset Password routes
async function ensurePasswordResetTable() {
    await pool.execute(`
        CREATE TABLE IF NOT EXISTS password_resets (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            token_hash VARCHAR(64) NOT NULL,
            expires_at DATETIME NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_password_resets_token (token_hash),
            INDEX idx_password_resets_user (user_id)
        )
    `);
}

app.get("/forgot-password", (req, res) => {
    if (req.session?.user) {
        return res.redirect(req.session.user.role === "admin" ? "/admin" : "/home");
    }
    res.render("forgot-password", { title: "Forgot Password" });
});

app.post("/forgot-password", authRateLimit, async (req, res, next) => {
    try {
        const email = String(req.body.email || "").trim().toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).render("forgot-password", {
                title: "Forgot Password",
                email,
                error: "Please enter a valid email address."
            });
        }

        await ensurePasswordResetTable();
        const [[user]] = await pool.query(
            "SELECT id, email FROM users WHERE LOWER(email) = ? LIMIT 1",
            [email]
        );

        if (user) {
            const rawToken = crypto.randomBytes(32).toString("hex");
            const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
            const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

            await pool.execute("DELETE FROM password_resets WHERE user_id = ? OR expires_at < NOW()", [user.id]);
            await pool.execute(
                "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
                [user.id, tokenHash, expiresAt]
            );

            const resetUrl = `${req.protocol}://${req.get("host")}/reset-password/${rawToken}`;
            await sendPasswordResetEmail({ to: user.email, resetUrl });
        }

        return res.render("forgot-password", {
            title: "Forgot Password",
            success: "If an account matches that email, a password reset link has been sent."
        });
    } catch (err) {
        next(err);
    }
});

app.get("/reset-password/:token", async (req, res, next) => {
    try {
        const token = String(req.params.token || "").trim();
        if (!/^[a-f0-9]{64}$/i.test(token)) {
            return res.status(400).render("reset-password", {
                title: "Reset Password",
                invalidToken: true,
                error: "This reset link is invalid or has expired."
            });
        }

        await ensurePasswordResetTable();
        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        const [[record]] = await pool.query(
            "SELECT id FROM password_resets WHERE token_hash = ? AND expires_at > NOW() LIMIT 1",
            [tokenHash]
        );

        if (!record) {
            return res.status(400).render("reset-password", {
                title: "Reset Password",
                invalidToken: true,
                error: "This reset link is invalid or has expired."
            });
        }

        res.render("reset-password", { title: "Reset Password", token });
    } catch (err) {
        next(err);
    }
});

app.post("/reset-password/:token", authRateLimit, async (req, res, next) => {
    try {
        const token = String(req.params.token || "").trim();
        const password = String(req.body.password || "");
        const confirmPassword = String(req.body.confirmPassword || "");

        if (!/^[a-f0-9]{64}$/i.test(token)) {
            return res.status(400).render("reset-password", {
                title: "Reset Password",
                invalidToken: true,
                error: "This reset link is invalid or has expired."
            });
        }
        if (password.length < 6 || password.length > 128) {
            return res.status(400).render("reset-password", {
                title: "Reset Password",
                token,
                error: "Password must be at least 6 characters."
            });
        }
        if (password !== confirmPassword) {
            return res.status(400).render("reset-password", {
                title: "Reset Password",
                token,
                error: "Passwords do not match."
            });
        }

        await ensurePasswordResetTable();
        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        const [[record]] = await pool.query(
            "SELECT id, user_id FROM password_resets WHERE token_hash = ? AND expires_at > NOW() LIMIT 1",
            [tokenHash]
        );

        if (!record) {
            return res.status(400).render("reset-password", {
                title: "Reset Password",
                invalidToken: true,
                error: "This reset link is invalid or has expired."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        await pool.execute("UPDATE users SET password = ? WHERE id = ?", [hashedPassword, record.user_id]);
        await pool.execute("DELETE FROM password_resets WHERE user_id = ?", [record.user_id]);

        res.render("reset-password", {
            title: "Reset Password",
            success: "Your password has been updated. You can now log in."
        });
    } catch (err) {
        next(err);
    }
});

// 3. Register route
app.get("/register", (req, res) => {
    res.render("register", { title: "Register" });
});

app.post("/register", authRateLimit, async (req, res) => {
    try {
        const username = String(req.body.username || "").trim();
        const password = String(req.body.password || "");
        if (!username || username.length < 3 || username.length > 50) {
            return res.status(400).send("Username must be between 3 and 50 characters.");
        }
        if (!password || password.length < 6 || password.length > 128) {
            return res.status(400).send("Password must be at least 6 characters.");
        }
        // Check if username already exists in database
        const [existingUser] = await pool.query(
            "SELECT id FROM users WHERE username = ?",
            [username]
        );
        if (existingUser.length > 0) {
            return res.status(400).send("Username is already taken.");
        }
        // Hash password with bcrypt
        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);
        // Insert new user into database (note: default role is 'user' or 'users')
        await pool.query(
            "INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, ?)",
            [username, `${username}@example.com`, hashedPassword, "user"]
        );
        // Redirect to login page on success
        res.redirect("/login");
    } catch (error) {
        console.error("Register error:", error);
        res.status(500).send("Internal Server Error");
    }
});

app.get("/admin", checkRole('admin'), async (req, res) => {
    try {
        res.render('admin/home', {
            title: "Admin Page",
            role: "admin",
            nav: "admin-nav",
        });
    } catch (err) {
        console.error("Failed to load admin dashboard:", err);
        res.status(500).send("Gagal memuat dashboard admin");
    }
})

// Admin comment moderation. All changes and their audit entries are written together.
app.get("/admin/comments", checkRole("admin"), async (req, res) => {
    try {
        const q = String(req.query.q || "").trim().slice(0, 120);
        const status = ["active", "removed", "reported", "all"].includes(req.query.status) ? req.query.status : "reported";
        const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : "";
        const clauses = [];
        const params = [];
        if (status === "active") clauses.push("c.is_removed = 0");
        if (status === "removed") clauses.push("c.is_removed = 1");
        if (status === "reported") clauses.push("EXISTS (SELECT 1 FROM comment_reports rp WHERE rp.comment_id = c.id AND rp.status = 'pending')");
        if (date) {
            clauses.push("DATE(c.created_at) = ?");
            params.push(date);
        }
        if (q) {
            clauses.push("(c.content LIKE ? OR u.username LIKE ? OR n.title LIKE ?)");
            const term = `%${q}%`;
            params.push(term, term, term);
        }
        const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
        const [comments] = await pool.execute(`SELECT c.id, c.user_id, c.novel_id, c.parent_id, c.reply_to_id, c.content, c.created_at, c.updated_at, c.is_removed, c.removal_reason,
            CASE WHEN u.role = 'admin' THEN 'Admin' ELSE u.username END AS username,
            n.title AS novel_title, n.chapter, n.chapter_title,
            CASE WHEN rtu.role = 'admin' THEN 'Admin' ELSE rtu.username END AS reply_to_author,
            rt.content AS reply_to_content,
            (SELECT COUNT(*) FROM comment_reports rp WHERE rp.comment_id = c.id AND rp.status = 'pending') AS pending_reports
            FROM comments c
            JOIN users u ON u.id = c.user_id
            JOIN novels n ON n.id = c.novel_id
            LEFT JOIN comments rt ON rt.id = COALESCE(c.reply_to_id, c.parent_id)
            LEFT JOIN users rtu ON rtu.id = rt.user_id
            ${where} ORDER BY pending_reports DESC, c.created_at DESC`, params);
        const [reports] = await pool.execute(`SELECT rp.id, rp.comment_id, rp.status, CASE rp.reason
            WHEN 'hate_speech' THEN 'Hate speech' WHEN 'illegal_content' THEN 'Illegal content'
            WHEN 'offensive_language' THEN 'Offensive language' WHEN 'personal_attack' THEN 'Personal attack'
            WHEN 'misleading_information' THEN 'Misleading information' WHEN 'repetitive_promotion' THEN 'Repetitive promotion'
            WHEN 'emotional_damage' THEN 'Emotional Damage'
            ELSE CONCAT(UPPER(LEFT(REPLACE(rp.reason, '_', ' '), 1)), SUBSTRING(REPLACE(rp.reason, '_', ' '), 2)) END AS reason,
            rp.details, rp.created_at, ru.username AS reporter_name, c.content, cu.username AS comment_author, n.title AS novel_title
            FROM comment_reports rp JOIN comments c ON c.id = rp.comment_id JOIN users ru ON ru.id = rp.user_id JOIN users cu ON cu.id = c.user_id JOIN novels n ON n.id = c.novel_id
            WHERE rp.status = 'pending' ORDER BY rp.created_at ASC`);

        const [allCommentReports] = await pool.execute(`
            SELECT rp.comment_id, rp.status,
                   CASE rp.reason
                       WHEN 'hate_speech' THEN 'Hate speech' WHEN 'illegal_content' THEN 'Illegal content'
                       WHEN 'offensive_language' THEN 'Offensive language' WHEN 'personal_attack' THEN 'Personal attack'
                       WHEN 'misleading_information' THEN 'Misleading information' WHEN 'repetitive_promotion' THEN 'Repetitive promotion'
                       WHEN 'emotional_damage' THEN 'Emotional Damage'
                       ELSE CONCAT(UPPER(LEFT(REPLACE(rp.reason, '_', ' '), 1)), SUBSTRING(REPLACE(rp.reason, '_', ' '), 2))
                   END AS reason,
                   rp.details, ru.username AS reporter_name
            FROM comment_reports rp
            JOIN users ru ON ru.id = rp.user_id
            ORDER BY rp.created_at DESC
        `);
        const reportsByComment = new Map();
        for (const r of allCommentReports) {
            if (!reportsByComment.has(r.comment_id)) reportsByComment.set(r.comment_id, []);
            reportsByComment.get(r.comment_id).push(r);
        }
        const enrichedComments = comments.map((c) => ({
            ...c,
            commentReports: reportsByComment.get(c.id) || []
        }));

        const historyLimit = [10, 100, 200, 500].includes(Number(req.query.historyLimit)) ? Number(req.query.historyLimit) : 10;
        const historySortMap = {
            date: "h.created_at",
            admin: "u.username",
            comment: "h.comment_id",
            action: "h.action",
            reason: "h.reason"
        };
        const historySort = historySortMap[req.query.historySort] ? req.query.historySort : "date";
        const historyDir = req.query.historyDir === "asc" ? "ASC" : "DESC";
        const [history] = await pool.execute(`SELECT h.comment_id, h.action, h.reason, h.content_snapshot, h.created_at, u.username AS admin_name
            FROM comment_moderation_history h JOIN users u ON u.id = h.admin_id ORDER BY ${historySortMap[historySort]} ${historyDir}, h.id ${historyDir} LIMIT ${historyLimit}`);
        res.render("admin/manage-comments", {
            title: "Comment moderation",
            role: "admin",
            nav: "admin-nav",
            comments: enrichedComments,
            reports,
            history,
            q,
            status,
            date,
            historyLimit,
            historySort,
            historyDir: historyDir.toLowerCase(),
            nextHistoryDir: historyDir === "ASC" ? "desc" : "asc",
            isCommentPage: true
        });
    } catch (err) {
        console.error("Load comment moderation error:", err);
        res.status(500).send("Could not load comment moderation. Apply migrations/comment_moderation.sql first.");
    }
});

app.post("/admin/comments/history/clear", checkRole("admin"), async (req, res) => {
    try {
        await pool.execute("DELETE FROM comment_moderation_history");
        res.redirect("/admin/comments");
    } catch (err) {
        console.error("Clear moderation history error:", err);
        res.status(500).send("Could not clear moderation history.");
    }
});

app.post("/admin/comments/:id/reply", checkRole("admin"), async (req, res) => {
    try {
        const targetId = Number(req.params.id);
        const content = String(req.body.content || "").trim();
        if (!Number.isSafeInteger(targetId) || targetId <= 0 || !content || content.length > 1000) {
            return res.status(400).send("Reply must be between 1 and 1000 characters.");
        }
        const [[target]] = await pool.execute("SELECT id, novel_id, parent_id FROM comments WHERE id = ? AND is_removed = 0", [targetId]);
        if (!target) return res.status(404).send("Active comment not found.");
        const parentId = target.parent_id || target.id;
        await pool.execute(
            "INSERT INTO comments (user_id, novel_id, parent_id, reply_to_id, content, is_read) VALUES (?, ?, ?, ?, ?, 0)",
            [req.session.user.id, target.novel_id, parentId, target.id, content]
        );
        res.redirect(safeRedirectBack(req, "/admin/comments?status=active"));
    } catch (err) {
        console.error("Admin reply comment error:", err);
        res.status(500).send("Could not save reply.");
    }
});

app.post("/admin/comments/:id/edit", checkRole("admin"), async (req, res) => {
    const commentId = Number(req.params.id);
    const content = String(req.body.content || "").trim();
    const reason = String(req.body.reason || "").trim();
    if (!Number.isSafeInteger(commentId) || commentId <= 0 || !content || content.length > 5000 || !reason || reason.length > 1000) return res.status(400).send("Comment and moderation reason are required.");
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const [[comment]] = await connection.execute("SELECT content, is_removed FROM comments WHERE id = ? FOR UPDATE", [commentId]);
        if (!comment || comment.is_removed) { await connection.rollback(); return res.status(404).send("Active comment not found."); }
        await connection.execute("INSERT INTO comment_moderation_history (comment_id, admin_id, action, reason, content_snapshot) VALUES (?, ?, 'edited', ?, ?)", [commentId, req.session.user.id, reason, comment.content]);
        await connection.execute("UPDATE comments SET content = ? WHERE id = ?", [content, commentId]);
        await connection.commit();
        res.redirect("/admin/comments?status=all");
    } catch (err) { await connection.rollback(); console.error("Moderate comment edit error:", err); res.status(500).send("Could not edit comment."); }
    finally { connection.release(); }
});

app.post("/admin/comments/:id/remove", checkRole("admin"), async (req, res) => {
    const commentId = Number(req.params.id);
    const reason = String(req.body.reason || "").trim();
    if (!Number.isSafeInteger(commentId) || commentId <= 0 || !reason || reason.length > 500) return res.status(400).send("A removal reason is required (maximum 500 characters).");
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const [[comment]] = await connection.execute("SELECT content, is_removed FROM comments WHERE id = ? FOR UPDATE", [commentId]);
        if (!comment) { await connection.rollback(); return res.status(404).send("Comment not found."); }
        if (!comment.is_removed) {
            await connection.execute("INSERT INTO comment_moderation_history (comment_id, admin_id, action, reason, content_snapshot) VALUES (?, ?, 'removed', ?, ?)", [commentId, req.session.user.id, reason, comment.content]);
            await connection.execute("UPDATE comments SET is_removed = 1, removal_reason = ?, moderated_by = ?, moderated_at = CURRENT_TIMESTAMP WHERE id = ?", [reason, req.session.user.id, commentId]);
        }
        await connection.commit();
        res.redirect("/admin/comments?status=removed");
    } catch (err) { await connection.rollback(); console.error("Remove comment error:", err); res.status(500).send("Could not remove comment."); }
    finally { connection.release(); }
});

app.post("/admin/comments/:id/restore", checkRole("admin"), async (req, res) => {
    const commentId = Number(req.params.id);
    const reason = String(req.body.reason || "").trim();
    if (!Number.isSafeInteger(commentId) || commentId <= 0 || !reason || reason.length > 1000) return res.status(400).send("A restoration reason is required.");
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const [[comment]] = await connection.execute("SELECT content, is_removed FROM comments WHERE id = ? FOR UPDATE", [commentId]);
        if (!comment) { await connection.rollback(); return res.status(404).send("Comment not found."); }
        if (comment.is_removed) {
            await connection.execute("INSERT INTO comment_moderation_history (comment_id, admin_id, action, reason, content_snapshot) VALUES (?, ?, 'restored', ?, ?)", [commentId, req.session.user.id, reason, comment.content]);
            await connection.execute("UPDATE comments SET is_removed = 0, removal_reason = NULL, moderated_by = ?, moderated_at = CURRENT_TIMESTAMP WHERE id = ?", [req.session.user.id, commentId]);
        }
        await connection.commit();
        res.redirect("/admin/comments?status=all");
    } catch (err) { await connection.rollback(); console.error("Restore comment error:", err); res.status(500).send("Could not restore comment."); }
    finally { connection.release(); }
});

app.post("/admin/comments/:id/delete", checkRole("admin"), async (req, res) => {
    const commentId = Number(req.params.id);
    if (!Number.isSafeInteger(commentId) || commentId <= 0) return res.status(400).send("Invalid comment ID.");
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const [[comment]] = await connection.execute("SELECT id, content FROM comments WHERE id = ? FOR UPDATE", [commentId]);
        if (!comment) { await connection.rollback(); return res.status(404).send("Comment not found."); }
        await connection.execute("INSERT INTO comment_moderation_history (comment_id, admin_id, action, reason, content_snapshot) VALUES (?, ?, 'permanently_deleted', 'Deleted by admin.', ?)", [commentId, req.session.user.id, comment.content]);
        await connection.execute("DELETE FROM comment_reactions WHERE comment_id = ?", [commentId]).catch(() => {});
        await connection.execute("DELETE FROM comment_reports WHERE comment_id = ?", [commentId]);
        await connection.execute("DELETE FROM reply_notification_reads WHERE reply_id = ?", [commentId]).catch(() => {});
        await connection.execute("UPDATE comments SET parent_id = NULL WHERE parent_id = ?", [commentId]).catch(() => {});
        await connection.execute("UPDATE comments SET reply_to_id = NULL WHERE reply_to_id = ?", [commentId]).catch(() => {});
        await connection.execute("DELETE FROM comments WHERE id = ?", [commentId]);
        await connection.commit();
        res.redirect(safeRedirectBack(req, "/admin/comments?status=active"));
    } catch (err) {
        await connection.rollback();
        console.error("Admin delete comment error:", err);
        res.status(500).send("Could not delete comment.");
    } finally {
        connection.release();
    }
});

app.post("/admin/comments/:id/permanent-delete", checkRole("admin"), async (req, res) => {
    const commentId = Number(req.params.id);
    const reason = String(req.body.reason || "").trim();
    if (!Number.isSafeInteger(commentId) || commentId <= 0 || !reason || reason.length > 1000) return res.status(400).send("A permanent deletion reason is required.");
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const [[comment]] = await connection.execute("SELECT content, is_removed FROM comments WHERE id = ? FOR UPDATE", [commentId]);
        if (!comment || !comment.is_removed) { await connection.rollback(); return res.status(404).send("Remove the comment before permanently deleting it."); }
        await connection.execute("INSERT INTO comment_moderation_history (comment_id, admin_id, action, reason, content_snapshot) VALUES (?, ?, 'permanently_deleted', ?, ?)", [commentId, req.session.user.id, reason, comment.content]);
        await connection.execute("DELETE FROM comment_reactions WHERE comment_id = ?", [commentId]).catch(() => {});
        await connection.execute("DELETE FROM comment_reports WHERE comment_id = ?", [commentId]);
        await connection.execute("DELETE FROM reply_notification_reads WHERE reply_id = ?", [commentId]).catch(() => {});
        await connection.execute("UPDATE comments SET parent_id = NULL WHERE parent_id = ?", [commentId]).catch(() => {});
        await connection.execute("UPDATE comments SET reply_to_id = NULL WHERE reply_to_id = ?", [commentId]).catch(() => {});
        await connection.execute("DELETE FROM comments WHERE id = ?", [commentId]);
        await connection.commit();
        res.redirect("/admin/comments?status=removed");
    } catch (err) { await connection.rollback(); console.error("Permanently delete comment error:", err); res.status(500).send("Could not permanently delete comment."); }
    finally { connection.release(); }
});

app.post("/admin/comments/reports/:id/review", checkRole("admin"), async (req, res) => {
    const reportId = Number(req.params.id);
    const resolution = req.body.resolution;
    const reason = String(req.body.reason || "").trim();
    if (!Number.isSafeInteger(reportId) || reportId <= 0 || !["action_taken", "no_violation"].includes(resolution) || !reason || reason.length > 1000) return res.status(400).send("Choose an outcome and provide a review reason.");
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const [[report]] = await connection.execute("SELECT rp.comment_id, rp.status, c.content, c.is_removed FROM comment_reports rp JOIN comments c ON c.id = rp.comment_id WHERE rp.id = ? FOR UPDATE", [reportId]);
        if (!report || report.status !== "pending") { await connection.rollback(); return res.status(404).send("Pending report not found."); }
        const finalStatus = resolution === "action_taken" ? "resolved" : "dismissed";
        await connection.execute("UPDATE comment_reports SET status = ?, resolution = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?", [finalStatus, resolution, req.session.user.id, reportId]);
        if (resolution === "action_taken" && !report.is_removed) {
            await connection.execute("INSERT INTO comment_moderation_history (comment_id, admin_id, action, reason, content_snapshot) VALUES (?, ?, 'removed', ?, ?)", [report.comment_id, req.session.user.id, reason, report.content]);
            await connection.execute("UPDATE comments SET is_removed = 1, removal_reason = ?, moderated_by = ?, moderated_at = CURRENT_TIMESTAMP WHERE id = ?", [reason, req.session.user.id, report.comment_id]);
        }
        await connection.execute("INSERT INTO comment_moderation_history (comment_id, admin_id, action, reason, content_snapshot) VALUES (?, ?, ?, ?, ?)", [report.comment_id, req.session.user.id, resolution === "action_taken" ? "report_action_taken" : "report_no_violation", reason, report.content]);
        await connection.commit();
        res.redirect("/admin/comments?status=reported");
    } catch (err) { await connection.rollback(); console.error("Review comment report error:", err); res.status(500).send("Could not review report."); }
    finally { connection.release(); }
});

// buat admin/user/manage
app.get("/admin/users/manage", checkRole(["admin"]), async (req, res) => {
    try {
        const [users] = await pool.execute(
            `SELECT u.id, u.username, u.email, u.created_at, u.is_active,
                    (SELECT COUNT(*) FROM bookmarks b WHERE b.user_id = u.id) AS bookmark_count,
                    (SELECT COUNT(*) FROM reading_activity ra WHERE ra.user_id = u.id) AS reading_count,
                    (SELECT MAX(ra.read_at) FROM reading_activity ra WHERE ra.user_id = u.id) AS last_active
             FROM users u WHERE u.role = 'user' ORDER BY u.id ASC`
        );
        // Tampilkan navbar sesuai role yang sedang login
        const currentRole = req.session.user.role;
        let currentNav = "admin-nav";

        res.render("admin/manage-user", {
            title: "Manage Users",
            role: currentRole,
            nav: currentNav,
            users
        });
    } catch (err) {
        console.error("Error fetching user:", err);
        res.status(500).send("Server error");
    }
});

// buat app.get untuk ambil semua novel
app.get("/admin/novel/manage", checkRole('admin'), async (req, res) => {
    try {
        const [novels] = await pool.execute(`
            SELECT n.id, n.chapter, n.chapter_title, n.title, n.synopsis, n.status, n.created_at, u.username AS author_name
            FROM novels n LEFT JOIN users u ON u.id = n.user_id ORDER BY n.created_at DESC
        `);
        res.render("admin/manage-novel", { title: "My Novel", role: "admin", nav: "admin-nav", isNovelPage: true, novels, sidebarNovels: novels.slice(0, 5) });
    } catch (err) {
        console.error("Error fetching novels:", err);
        res.status(500).send("Gagal memuat daftar novel");
    }
});

app.post("/admin/novel/manage", checkRole("admin"), async (req, res) => {
    try {
        const title = String(req.body.title || "").trim();
        const category = String(req.body.category || "").trim().slice(0, 100) || "General";
        const chapter = Math.max(1, Number.parseInt(req.body.chapter, 10) || 1);
        const chapterTitle = String(req.body.chapter_title || "").trim();
        const synopsis = String(req.body.synopsis || "").trim();
        const content = String(req.body.content || "").trim();
        const status = req.body.status === "published" ? "published" : "draft";
        if (!title || !content) return res.status(400).send("Judul dan isi novel wajib diisi");
        const [result] = await pool.execute(
            "INSERT INTO novels (user_id, chapter, chapter_title, title, category, synopsis, content, image_url, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [req.session.user.id, chapter, chapterTitle || null, title, category, synopsis || null, content, sanitizeImageUrl(req.body.image_url), status]
        );
        res.redirect(`/admin/novel/${result.insertId}/edit`);
    } catch (err) {
        console.error("Create novel error:", err);
        res.status(500).send("Gagal menyimpan novel");
    }
});

app.get("/admin/novel/:id/edit", checkRole("admin"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("ID novel tidak valid");
        const [[editingNovel]] = await pool.execute("SELECT id, chapter, chapter_title, title, category, synopsis, content, image_url, status FROM novels WHERE id = ?", [novelId]);
        if (!editingNovel) return res.status(404).send("Novel tidak ditemukan");
        const [storyChapters] = await pool.execute("SELECT id, chapter, chapter_title, status FROM novels WHERE LOWER(TRIM(title)) = LOWER(TRIM(?)) ORDER BY chapter ASC, id ASC", [editingNovel.title]);
        const [novels] = await pool.execute("SELECT id, chapter, chapter_title, title, category, synopsis, status, created_at, (SELECT username FROM users WHERE users.id = novels.user_id) AS author_name FROM novels ORDER BY created_at DESC");
        res.render("admin/manage-novel", { title: "Edit Novel", role: "admin", nav: "admin-nav", isNovelPage: true, novels, sidebarNovels: novels.slice(0, 5), editingNovel, storyChapters, baseNovelId: editingNovel.id });
    } catch (err) {
        console.error("Load novel editor error:", err);
        res.status(500).send("Gagal membuka editor novel");
    }
});

app.get("/admin/novel/:id/add-chapter", checkRole("admin"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("ID novel tidak valid");
        const [[baseNovel]] = await pool.execute("SELECT id, chapter, chapter_title, title, category, synopsis, image_url FROM novels WHERE id = ?", [novelId]);
        if (!baseNovel) return res.status(404).send("Novel tidak ditemukan");
        const [storyChapters] = await pool.execute("SELECT id, chapter, chapter_title, status FROM novels WHERE LOWER(TRIM(title)) = LOWER(TRIM(?)) ORDER BY chapter ASC, id ASC", [baseNovel.title]);
        const nextChapter = storyChapters.reduce((max, item) => Math.max(max, Number(item.chapter || 1)), 0) + 1;
        const [novels] = await pool.execute("SELECT id, chapter, chapter_title, title, category, synopsis, status, created_at, (SELECT username FROM users WHERE users.id = novels.user_id) AS author_name FROM novels ORDER BY created_at DESC");
        res.render("admin/manage-novel", {
            title: `Add Chapter - ${baseNovel.title}`,
            role: "admin",
            nav: "admin-nav",
            isNovelPage: true,
            novels,
            sidebarNovels: novels.slice(0, 5),
            storyChapters,
            baseNovelId: baseNovel.id,
            addingChapterTo: {
                id: baseNovel.id,
                title: baseNovel.title,
                category: baseNovel.category || "",
                synopsis: baseNovel.synopsis,
                image_url: baseNovel.image_url,
                chapter: nextChapter,
                chapter_title: ""
            }
        });
    } catch (err) {
        console.error("Load add chapter error:", err);
        res.status(500).send("Gagal membuka form tambah chapter");
    }
});

app.post("/admin/novel/:id/edit", checkRole("admin"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const title = String(req.body.title || "").trim();
        const category = String(req.body.category || "").trim().slice(0, 100) || "General";
        const chapter = Math.max(1, Number.parseInt(req.body.chapter, 10) || 1);
        const chapterTitle = String(req.body.chapter_title || "").trim();
        const synopsis = String(req.body.synopsis || "").trim();
        const content = String(req.body.content || "").trim();
        const imageUrl = sanitizeImageUrl(req.body.image_url);
        const status = req.body.status === "published" ? "published" : "draft";
        if (!Number.isSafeInteger(novelId) || novelId <= 0 || !title || !content) return res.status(400).send("Judul dan isi novel wajib diisi");
        await pool.execute("UPDATE novels SET chapter = ?, chapter_title = ?, title = ?, category = ?, synopsis = ?, content = ?, image_url = ?, status = ? WHERE id = ?", [chapter, chapterTitle || null, title, category, synopsis || null, content, imageUrl, status, novelId]);
        res.redirect(`/admin/novel/${novelId}/edit`);
    } catch (err) {
        console.error("Update novel error:", err);
        res.status(500).send("Gagal menyimpan perubahan novel");
    }
});

app.post("/admin/novel/:id/status", checkRole("admin"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const status = req.body.status;
        if (!Number.isSafeInteger(novelId) || novelId <= 0 || !["draft", "published"].includes(status)) return res.status(400).send("Status tidak valid");
        await pool.execute("UPDATE novels SET status = ? WHERE id = ?", [status, novelId]);
        res.redirect("/admin/novel/manage");
    } catch (err) {
        console.error("Update novel status error:", err);
        res.status(500).send("Gagal mengubah status novel");
    }
});

app.post("/admin/novel/:id/delete", checkRole("admin"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("ID novel tidak valid");
        const safeExec = async (sql, params) => {
            try {
                await pool.execute(sql, params);
            } catch (err) {
                if (err.code !== "ER_NO_SUCH_TABLE") throw err;
            }
        };
        await safeExec("DELETE cr FROM comment_reports cr JOIN comments c ON c.id = cr.comment_id WHERE c.novel_id = ?", [novelId]);
        await safeExec("DELETE crx FROM comment_reactions crx JOIN comments c ON c.id = crx.comment_id WHERE c.novel_id = ?", [novelId]);
        await safeExec("DELETE rnr FROM reply_notification_reads rnr JOIN comments c ON c.id = rnr.reply_id WHERE c.novel_id = ?", [novelId]);
        await safeExec("DELETE FROM comments WHERE novel_id = ?", [novelId]);
        await safeExec("DELETE FROM bookmarks WHERE novel_id = ?", [novelId]);
        await safeExec("DELETE FROM reading_activity WHERE novel_id = ?", [novelId]);
        await safeExec("DELETE FROM novel_likes WHERE novel_id = ?", [novelId]);
        await safeExec("DELETE FROM likes WHERE novels_id = ?", [novelId]);
        await pool.execute("DELETE FROM novels WHERE id = ?", [novelId]);
        res.redirect("/admin/novel/manage");
    } catch (err) {
        console.error("Delete novel error:", err);
        res.status(500).send("Gagal menghapus novel");
    }
});

app.get("/admin/users/:id/edit", checkRole("admin"), async (req, res) => {
    try {
        const userId = Number(req.params.id);
        if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).send("ID user tidak valid");
        const [[editUser]] = await pool.execute("SELECT id, username, email, created_at FROM users WHERE id = ? AND role = 'user'", [userId]);
        if (!editUser) return res.status(404).send("User tidak ditemukan");
        res.render("admin/edit-user", { title: "Edit User", role: "admin", nav: "admin-nav", editUser });
    } catch (err) {
        console.error("Load user editor error:", err);
        res.status(500).send("Gagal membuka data user");
    }
});

app.post("/admin/users/:id/edit", checkRole("admin"), async (req, res) => {
    try {
        const userId = Number(req.params.id);
        const username = String(req.body.username || "").trim();
        const email = String(req.body.email || "").trim();
        if (!Number.isSafeInteger(userId) || userId <= 0 || !username || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).send("Username dan email yang valid wajib diisi");
        }
        const [[duplicate]] = await pool.execute("SELECT id FROM users WHERE (username = ? OR email = ?) AND id <> ? LIMIT 1", [username, email, userId]);
        if (duplicate) return res.status(409).send("Username atau email sudah digunakan");
        const [result] = await pool.execute("UPDATE users SET username = ?, email = ? WHERE id = ? AND role = 'user'", [username, email, userId]);
        if (!result.affectedRows) return res.status(404).send("User tidak ditemukan");
        res.redirect(`/admin/users/${userId}/activity`);
    } catch (err) {
        console.error("Update user error:", err);
        res.status(500).send("Gagal menyimpan perubahan user");
    }
});

app.post("/admin/users/:id/access", checkRole("admin"), async (req, res) => {
    try {
        const userId = Number(req.params.id);
        const active = req.body.active === "1" ? 1 : 0;
        if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).send("ID user tidak valid");
        await pool.execute("UPDATE users SET is_active = ? WHERE id = ? AND role = 'user'", [active, userId]);
        res.redirect("/admin/users/manage");
    } catch (err) {
        console.error("Update user access error:", err);
        res.status(500).send("Gagal mengubah akses user");
    }
});

app.get("/admin/users/:id/activity", checkRole("admin"), async (req, res) => {
    try {
        const userId = Number(req.params.id);
        if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).send("Invalid user ID.");
        const [[targetUser]] = await pool.execute("SELECT id, username, email, created_at FROM users WHERE id = ? AND role = 'user'", [userId]);
        if (!targetUser) return res.status(404).send("User tidak ditemukan");
        const [activity] = await pool.execute(`SELECT ra.read_at, n.id AS novel_id, n.title FROM reading_activity ra JOIN novels n ON n.id = ra.novel_id WHERE ra.user_id = ? ORDER BY ra.read_at DESC LIMIT 100`, [userId]);
        const [bookmarks] = await pool.execute(`SELECT n.id, n.title, b.created_at FROM bookmarks b JOIN novels n ON n.id = b.novel_id WHERE b.user_id = ? ORDER BY b.created_at DESC`, [userId]);
        res.render("admin/user-activity", { title: "Aktivitas User", role: "admin", nav: "admin-nav", targetUser, activity, bookmarks });
    } catch (err) {
        console.error("Load user activity error:", err);
        res.status(500).send("Gagal memuat aktivitas user");
    }
});

function groupNovelsIntoStories(rows) {
    const storyMap = new Map();
    for (const row of rows) {
        const key = row.story_id ? `id:${row.story_id}` : `title:${String(row.title || "").trim().toLowerCase()}`;
        if (!storyMap.has(key)) {
            storyMap.set(key, {
                id: row.id,
                storyId: row.story_id || row.id,
                storyTitle: row.title,
                title: row.title,
                category: String(row.category || "").trim() || "General",
                synopsis: row.synopsis || "",
                image_url: row.image_url || null,
                author_name: row.author_name || "Novel Workspace",
                created_at: row.created_at,
                is_bookmarked: Boolean(row.is_bookmarked),
                likeCount: 0,
                rawPages: []
            });
        }
        const story = storyMap.get(key);
        if (!story.image_url && row.image_url) story.image_url = row.image_url;
        if (!story.synopsis && row.synopsis) story.synopsis = row.synopsis;
        if (story.category === "General" && String(row.category || "").trim()) story.category = String(row.category).trim();
        if (row.is_bookmarked) story.is_bookmarked = true;
        story.likeCount += Number(row.like_count || 0);
        if (new Date(row.created_at) > new Date(story.created_at)) story.created_at = row.created_at;
        story.rawPages.push(row);
    }

    return Array.from(storyMap.values()).map((story) => {
        const ordered = story.rawPages
            .slice()
            .sort((a, b) => (Number(a.chapter || 1) - Number(b.chapter || 1)) || (a.id - b.id));
        const pages = ordered.map((page, index) => ({
            id: page.id,
            pageNumber: index + 1,
            chapter: Number(page.chapter || index + 1),
            chapterTitle: page.chapter_title || "",
            title: page.chapter_title || `Chapter ${Number(page.chapter || index + 1)}`,
            content: page.content || "",
            isBookmarked: Boolean(page.is_bookmarked),
            isLiked: Boolean(page.is_liked),
            likeCount: Number(page.like_count || 0),
            created_at: page.created_at
        }));
        return {
            id: ordered[0].id,
            storyId: story.storyId,
            storyTitle: story.storyTitle,
            title: story.title,
            category: story.category,
            synopsis: story.synopsis,
            image_url: story.image_url,
            author_name: story.author_name,
            created_at: story.created_at,
            is_bookmarked: story.is_bookmarked,
            likeCount: story.likeCount,
            pageCount: pages.length,
            pages
        };
    });
}

app.get("/user", checkRole(["user", "admin"]), (req, res) => res.redirect("/user/novel"));
app.get("/user/novel", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const [rows] = await pool.execute(`
            SELECT n.id, n.chapter, n.title, n.category, n.synopsis, n.image_url, n.created_at, u.username AS author_name,
                   EXISTS(SELECT 1 FROM bookmarks b WHERE b.novel_id = n.id AND b.user_id = ?) AS is_bookmarked,
                   (SELECT COUNT(*) FROM novel_likes nl WHERE nl.novel_id = n.id) AS like_count
            FROM novels n
            LEFT JOIN users u ON u.id = n.user_id
            WHERE n.status = 'published'
            ORDER BY n.created_at DESC, n.id DESC
        `, [req.session.user.id]);
        const novels = groupNovelsIntoStories(rows);
        res.render("users/home", { title: "Novel Terbaru", role: "user", nav: "user-nav", novels });
    } catch (err) {
        console.error("Load published novels error:", err);
        res.status(500).send("Gagal memuat novel");
    }
});

app.get("/user/novel/:id/detail", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("Invalid novel ID.");
        const [[requestedNovel]] = await pool.execute(`
            SELECT n.id, n.chapter, n.chapter_title, n.title, n.category, n.synopsis, n.image_url, n.created_at, u.username AS author_name
            FROM novels n
            LEFT JOIN users u ON u.id = n.user_id
            WHERE n.id = ? AND n.status = 'published'
        `, [novelId]);
        if (!requestedNovel) return res.status(404).send("Novel tidak ditemukan");

        const [storyRows] = await pool.execute(`
            SELECT n.id, n.chapter, n.chapter_title, n.title, n.category, n.synopsis, n.image_url, n.created_at, u.username AS author_name,
                   EXISTS(SELECT 1 FROM bookmarks b WHERE b.novel_id = n.id AND b.user_id = ?) AS is_bookmarked,
                   EXISTS(SELECT 1 FROM novel_likes nl WHERE nl.novel_id = n.id AND nl.user_id = ?) AS is_liked,
                   (SELECT COUNT(*) FROM novel_likes nl WHERE nl.novel_id = n.id) AS like_count
            FROM novels n
            LEFT JOIN users u ON u.id = n.user_id
            WHERE n.status = 'published' AND LOWER(TRIM(n.title)) = LOWER(TRIM(?))
            ORDER BY n.chapter ASC, n.id ASC
        `, [req.session.user.id, req.session.user.id, requestedNovel.title]);

        const [story] = groupNovelsIntoStories(storyRows.length ? storyRows : [requestedNovel]);
        const firstChapter = story.pages[0] || null;
        const latestChapter = story.pages[story.pages.length - 1] || null;

        res.render("users/novel-detail", {
            title: `${story.title} — Overview`,
            role: "user",
            nav: "user-nav",
            novel: story,
            pages: story.pages,
            pageCount: story.pageCount,
            firstChapter,
            latestChapter,
            isBookmarked: story.is_bookmarked
        });
    } catch (err) {
        console.error("Load novel detail error:", err);
        res.status(500).send("Gagal memuat detail novel");
    }
});
app.get("/user/novel/:id", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("Invalid novel ID.");
        const [[requestedNovel]] = await pool.execute(`
            SELECT n.id, n.chapter, n.chapter_title, n.title, n.synopsis, n.content, n.image_url, n.created_at, u.username AS author_name
            FROM novels n
            LEFT JOIN users u ON u.id = n.user_id
            WHERE n.id = ? AND n.status = 'published'
        `, [novelId]);
        if (!requestedNovel) return res.status(404).send("Novel tidak ditemukan");

        const [storyRows] = await pool.execute(`
            SELECT n.id, n.chapter, n.chapter_title, n.title, n.synopsis, n.content, n.image_url, n.created_at, u.username AS author_name,
                   EXISTS(SELECT 1 FROM bookmarks b WHERE b.novel_id = n.id AND b.user_id = ?) AS is_bookmarked,
                   EXISTS(SELECT 1 FROM novel_likes nl WHERE nl.novel_id = n.id AND nl.user_id = ?) AS is_liked,
                   (SELECT COUNT(*) FROM novel_likes nl WHERE nl.novel_id = n.id) AS like_count
            FROM novels n
            LEFT JOIN users u ON u.id = n.user_id
            WHERE n.status = 'published' AND LOWER(TRIM(n.title)) = LOWER(TRIM(?))
            ORDER BY n.chapter ASC, n.id ASC
        `, [req.session.user.id, req.session.user.id, requestedNovel.title]);

        const [story] = groupNovelsIntoStories(storyRows.length ? storyRows : [requestedNovel]);
        const requestedPageParam = Number.parseInt(req.query.page, 10);
        const matchedIndex = story.pages.findIndex((p) => p.id === novelId);
        const initialPage = Number.isSafeInteger(requestedPageParam) && requestedPageParam >= 1 && requestedPageParam <= story.pages.length
            ? requestedPageParam
            : (matchedIndex >= 0 ? matchedIndex + 1 : 1);

        await pool.execute("INSERT INTO reading_activity (user_id, novel_id) VALUES (?, ?)", [req.session.user.id, story.id]);
        const pageIds = story.pages.map((p) => p.id);
        const placeholders = pageIds.map(() => "?").join(", ");
        await pool.execute(
            `INSERT IGNORE INTO reply_notification_reads (user_id, reply_id)
             SELECT ?, id FROM comments WHERE parent_id IS NOT NULL AND novel_id IN (${placeholders}) AND is_removed = 0`,
            [req.session.user.id, ...pageIds]
        ).catch(() => {});
        await pool.execute(
            `UPDATE comment_reactions cr JOIN comments c ON c.id = cr.comment_id SET cr.is_read = 1 WHERE c.user_id = ? AND c.novel_id IN (${placeholders}) AND cr.is_read = 0`,
            [req.session.user.id, ...pageIds]
        ).catch(() => {});
        await pool.execute(
            `UPDATE comment_reports crp JOIN comments c ON c.id = crp.comment_id SET crp.author_read = 1 WHERE c.user_id = ? AND c.novel_id IN (${placeholders}) AND crp.author_read = 0`,
            [req.session.user.id, ...pageIds]
        ).catch(() => {});
        const [allComments] = await pool.execute(`
            SELECT c.id, c.novel_id, c.parent_id, c.reply_to_id, c.user_id, c.content, c.created_at, c.updated_at,
                   (c.updated_at > c.created_at) AS was_edited, c.is_removed, c.removal_reason,
                   (c.user_id = ?) AS is_mine,
                   CASE WHEN u.role = 'admin' THEN 'Admin' ELSE u.username END AS username,
                   rt.id AS target_comment_id,
                   CASE WHEN rtu.role = 'admin' THEN 'Admin' ELSE rtu.username END AS reply_to_author,
                   rt.content AS reply_to_content,
                   (SELECT COUNT(*) FROM comment_reactions cr WHERE cr.comment_id = c.id AND cr.reaction = 'like') AS like_count,
                   (SELECT COUNT(*) FROM comment_reactions cr WHERE cr.comment_id = c.id AND cr.reaction = 'dislike') AS dislike_count,
                   (SELECT cr.reaction FROM comment_reactions cr WHERE cr.comment_id = c.id AND cr.user_id = ? LIMIT 1) AS user_reaction,
                   myrp.reason AS my_report_reason,
                   myrp.details AS my_report_details,
                   myrp.status AS my_report_status
            FROM comments c
            JOIN users u ON u.id = c.user_id
            LEFT JOIN comments rt ON rt.id = COALESCE(c.reply_to_id, c.parent_id)
            LEFT JOIN users rtu ON rtu.id = rt.user_id
            LEFT JOIN comment_reports myrp ON myrp.comment_id = c.id AND myrp.user_id = ?
            WHERE c.novel_id IN (${placeholders})
            ORDER BY c.created_at DESC
        `, [req.session.user.id, req.session.user.id, req.session.user.id, ...pageIds]);

        const repliesByParent = new Map();
        const topLevelByPage = new Map();
        for (const comment of allComments) {
            const rawTarget = String(comment.reply_to_content || "").trim();
            const reply_to_snippet = rawTarget.length > 90 ? `${rawTarget.slice(0, 90)}...` : rawTarget;
            const formattedReason = comment.my_report_reason
                ? String(comment.my_report_reason).replace(/_/g, " ").replace(/^\w/, (ch) => ch.toUpperCase())
                : "";
            const enriched = {
                ...comment,
                reply_to_id: comment.target_comment_id || comment.parent_id,
                reply_to_snippet,
                like_count: Number(comment.like_count || 0),
                dislike_count: Number(comment.dislike_count || 0),
                is_liked: comment.user_reaction === "like",
                is_disliked: comment.user_reaction === "dislike",
                has_reported: Boolean(comment.my_report_reason),
                my_report_reason: formattedReason,
                deleted_by_author: comment.removal_reason === "Deleted by the author." || comment.removal_reason === "The comment doesn't exist."
            };
            if (comment.parent_id) {
                if (!repliesByParent.has(comment.parent_id)) repliesByParent.set(comment.parent_id, []);
                repliesByParent.get(comment.parent_id).push(enriched);
            } else {
                if (!topLevelByPage.has(comment.novel_id)) topLevelByPage.set(comment.novel_id, []);
                topLevelByPage.get(comment.novel_id).push(enriched);
            }
        }
        story.pages = story.pages.map((page) => {
            const topComments = (topLevelByPage.get(page.id) || []).map((c) => ({
                ...c,
                replies: (repliesByParent.get(c.id) || []).slice().reverse()
            }));
            const totalCount = topComments.reduce((sum, c) => sum + 1 + c.replies.length, 0);
            return { ...page, comments: topComments, commentCount: totalCount };
        });

        res.render("users/novel", {
            title: story.title,
            role: "user",
            nav: "user-nav",
            novel: story,
            pages: story.pages,
            pageCount: story.pageCount,
            initialPage,
            isBookmarked: story.is_bookmarked,
            reportSubmitted: req.query.reported === "1"
        });
    } catch (err) {
        console.error("Read novel error:", err);
        res.status(500).send("Gagal membuka novel");
    }
});
app.post("/user/novel/:id/comments", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const content = String(req.body.content || "").trim();
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("Invalid novel");
        if (!content || content.length > 1000) return res.status(400).send("Comment must be between 1 and 1000 characters");
        const [[novel]] = await pool.execute("SELECT id FROM novels WHERE id = ? AND status = 'published'", [novelId]);
        if (!novel) return res.status(404).send("Novel not found");
        await pool.execute("INSERT INTO comments (user_id, novel_id, content) VALUES (?, ?, ?)", [req.session.user.id, novelId, content]);
        res.redirect(`/user/novel/${novelId}#comments`);
    } catch (err) {
        console.error("Post novel comment error:", err);
        res.status(500).send("Could not save comment");
    }
});

app.post("/user/comments/:id/reply", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const targetId = Number(req.params.id);
        const content = String(req.body.content || "").trim();
        if (!Number.isSafeInteger(targetId) || targetId <= 0) return res.status(400).send("Invalid comment");
        if (!content || content.length > 1000) return res.status(400).send("Reply must be between 1 and 1000 characters");
        const [[target]] = await pool.execute("SELECT id, novel_id, parent_id FROM comments WHERE id = ? AND is_removed = 0", [targetId]);
        if (!target) return res.status(404).send("Comment not found");
        const parentId = target.parent_id || target.id;
        await pool.execute(
            "INSERT INTO comments (user_id, novel_id, parent_id, reply_to_id, content, is_read) VALUES (?, ?, ?, ?, ?, 0)",
            [req.session.user.id, target.novel_id, parentId, target.id, content]
        );
        res.redirect(`/user/novel/${target.novel_id}#comment-${parentId}`);
    } catch (err) {
        console.error("Reply comment error:", err);
        res.status(500).send("Could not save reply");
    }
});

app.post("/user/comments/:id/reaction", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const commentId = Number(req.params.id);
        const reaction = req.body.reaction === "dislike" ? "dislike" : (req.body.reaction === "like" ? "like" : "");
        if (!Number.isSafeInteger(commentId) || commentId <= 0 || !reaction) return res.status(400).send("Invalid reaction.");
        const [[comment]] = await pool.execute("SELECT id, novel_id FROM comments WHERE id = ? AND is_removed = 0", [commentId]);
        if (!comment) return res.status(404).send("Comment not found.");
        const [[existing]] = await pool.execute("SELECT id, reaction FROM comment_reactions WHERE user_id = ? AND comment_id = ?", [req.session.user.id, commentId]);
        if (existing) {
            if (existing.reaction === reaction) {
                await pool.execute("DELETE FROM comment_reactions WHERE id = ?", [existing.id]);
            } else {
                await pool.execute("UPDATE comment_reactions SET reaction = ?, is_read = 0 WHERE id = ?", [reaction, existing.id]);
            }
        } else {
            await pool.execute("INSERT INTO comment_reactions (user_id, comment_id, reaction, is_read) VALUES (?, ?, ?, 0)", [req.session.user.id, commentId, reaction]);
        }
        res.redirect(`/user/novel/${comment.novel_id}#comment-${commentId}`);
    } catch (err) {
        console.error("Comment reaction error:", err);
        res.status(500).send("Could not update reaction.");
    }
});

app.post("/user/comments/:id/edit", checkRole(["user", "admin"]), async (req, res) => {
    const commentId = Number(req.params.id);
    const content = String(req.body.content || "").trim();
    if (!Number.isSafeInteger(commentId) || commentId <= 0 || !content || content.length > 1000) return res.status(400).send("Comment must be between 1 and 1000 characters.");
    const [[comment]] = await pool.execute("SELECT novel_id FROM comments WHERE id = ? AND user_id = ? AND is_removed = 0", [commentId, req.session.user.id]);
    if (!comment) return res.status(404).send("Your active comment was not found.");
    await pool.execute("UPDATE comments SET content = ? WHERE id = ? AND user_id = ? AND is_removed = 0", [content, commentId, req.session.user.id]);
    res.redirect(`/user/novel/${comment.novel_id}#comments`);
});

app.post("/user/comments/:id/delete", checkRole(["user", "admin"]), async (req, res) => {
    const commentId = Number(req.params.id);
    if (!Number.isSafeInteger(commentId) || commentId <= 0) return res.status(400).send("Invalid comment.");
    const [[comment]] = await pool.execute("SELECT novel_id FROM comments WHERE id = ? AND user_id = ? AND is_removed = 0", [commentId, req.session.user.id]);
    if (!comment) return res.status(404).send("Your active comment was not found.");
    await pool.execute("UPDATE comments SET is_removed = 1, removal_reason = 'The comment doesn\\'t exist.' WHERE id = ? AND user_id = ?", [commentId, req.session.user.id]);
    res.redirect(`/user/novel/${comment.novel_id}#comments`);
});

app.post("/user/comments/:id/report", checkRole(["user", "admin"]), async (req, res) => {
    const commentId = Number(req.params.id);
    const reason = String(req.body.reason || "");
    const details = String(req.body.details || "").trim();
    const allowedReasons = ["spam", "scam", "harassment", "threats", "hate_speech", "illegal_content", "offensive_language", "personal_attack", "misleading_information", "repetitive_promotion", "emotional_damage", "other"];
    if (!Number.isSafeInteger(commentId) || commentId <= 0 || !allowedReasons.includes(reason) || details.length > 1000) return res.status(400).send("Choose a valid report reason.");
    const [[comment]] = await pool.execute("SELECT novel_id FROM comments WHERE id = ? AND user_id <> ? AND is_removed = 0", [commentId, req.session.user.id]);
    if (!comment) return res.status(404).send("Comment not found.");
    try {
        await pool.execute("INSERT INTO comment_reports (comment_id, user_id, reason, details) VALUES (?, ?, ?, ?)", [commentId, req.session.user.id, reason, details || null]);
    } catch (err) {
        if (err.code === "ER_DUP_ENTRY") return res.status(409).send("You have already reported this comment.");
        throw err;
    }
    res.redirect(`/user/novel/${comment.novel_id}?reported=1#comments`);
});

app.post("/user/novel/:id/like", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const [[novel]] = await pool.execute("SELECT id FROM novels WHERE id = ? AND status = 'published'", [novelId]);
        if (!novel) return res.status(404).send("Novel not found");
        const [[existing]] = await pool.execute("SELECT id FROM novel_likes WHERE user_id = ? AND novel_id = ?", [req.session.user.id, novelId]);
        if (existing) await pool.execute("DELETE FROM novel_likes WHERE id = ?", [existing.id]);
        else await pool.execute("INSERT INTO novel_likes (user_id, novel_id) VALUES (?, ?)", [req.session.user.id, novelId]);
        res.redirect(`/user/novel/${novelId}`);
    } catch (err) {
        console.error("Like update error:", err);
        res.status(500).send("Could not update like");
    }
});

app.post("/user/novel/:id/bookmark", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const [[novel]] = await pool.execute("SELECT id FROM novels WHERE id = ? AND status = 'published'", [novelId]);
        if (!novel) return res.status(404).send("Novel tidak ditemukan");
        const [[existing]] = await pool.execute("SELECT id FROM bookmarks WHERE user_id = ? AND novel_id = ?", [req.session.user.id, novelId]);
        if (existing) await pool.execute("DELETE FROM bookmarks WHERE id = ?", [existing.id]);
        else await pool.execute("INSERT INTO bookmarks (user_id, novel_id) VALUES (?, ?)", [req.session.user.id, novelId]);
        res.redirect(safeRedirectBack(req, "/user/novel"));
    } catch (err) {
        console.error("Bookmark update error:", err);
        res.status(500).send("Gagal memperbarui bookmark");
    }
});
app.get("/user/bookmarks", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const [bookmarks] = await pool.execute(`
            SELECT n.id, n.chapter, n.chapter_title, n.title, n.synopsis, n.image_url, u.username AS author_name, b.created_at
            FROM bookmarks b
            JOIN novels n ON n.id = b.novel_id
            LEFT JOIN users u ON u.id = n.user_id
            WHERE b.user_id = ? AND n.status = 'published'
            ORDER BY b.created_at DESC
        `, [req.session.user.id]);
        if (bookmarks.length > 0 && req.query.list !== "1") {
            return res.redirect(`/user/novel/${bookmarks[0].id}`);
        }
        res.render("users/bookmarks", { title: "My Bookmarks", role: "user", nav: "user-nav", bookmarks });
    } catch (err) {
        console.error("Load bookmarks error:", err);
        res.status(500).send("Gagal memuat bookmark");
    }
});
app.get("/user/notifications", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const [replyNotifications] = await pool.execute(`
            SELECT 'reply' AS notif_type, r.id, r.novel_id, r.parent_id AS target_id, r.content, r.created_at,
                   CASE WHEN u.role = 'admin' THEN 'Admin' ELSE u.username END AS actor_name,
                   CASE WHEN rtu.role = 'admin' THEN 'Admin' ELSE rtu.username END AS parent_author_name,
                   rt.content AS target_content,
                   n.title AS novel_title, n.chapter, n.chapter_title,
                   EXISTS(
                       SELECT 1 FROM reply_notification_reads rnr
                       WHERE rnr.user_id = ? AND rnr.reply_id = r.id
                   ) AS is_read
            FROM comments r
            JOIN comments p ON p.id = r.parent_id
            JOIN comments rt ON rt.id = COALESCE(r.reply_to_id, r.parent_id)
            JOIN users u ON u.id = r.user_id
            JOIN users rtu ON rtu.id = rt.user_id
            JOIN novels n ON n.id = r.novel_id
            WHERE r.parent_id IS NOT NULL AND r.user_id <> ? AND r.is_removed = 0
            ORDER BY r.created_at DESC
            LIMIT 40
        `, [req.session.user.id, req.session.user.id]);

        const [likeNotifications] = await pool.execute(`
            SELECT 'like' AS notif_type, cr.id, c.novel_id, c.id AS target_id, c.content AS target_content,
                   '' AS content, cr.created_at,
                   CASE WHEN u.role = 'admin' THEN 'Admin' ELSE u.username END AS actor_name,
                   '' AS parent_author_name,
                   n.title AS novel_title, n.chapter, n.chapter_title,
                   cr.is_read
            FROM comment_reactions cr
            JOIN comments c ON c.id = cr.comment_id
            JOIN users u ON u.id = cr.user_id
            JOIN novels n ON n.id = c.novel_id
            WHERE c.user_id = ? AND cr.user_id <> ? AND cr.reaction = 'like' AND c.is_removed = 0
            ORDER BY cr.created_at DESC
            LIMIT 40
        `, [req.session.user.id, req.session.user.id]);

        const [reportNotifications] = await pool.execute(`
            SELECT 'reported' AS notif_type, crp.id, c.novel_id, c.id AS target_id, c.content AS target_content,
                   '' AS content, crp.created_at,
                   '' AS actor_name, '' AS parent_author_name,
                   n.title AS novel_title, n.chapter, n.chapter_title,
                   crp.author_read AS is_read
            FROM comment_reports crp
            JOIN comments c ON c.id = crp.comment_id
            JOIN novels n ON n.id = c.novel_id
            WHERE c.user_id = ? AND crp.user_id <> ? AND c.is_removed = 0
            ORDER BY crp.created_at DESC
            LIMIT 40
        `, [req.session.user.id, req.session.user.id]);

        const notifications = [...replyNotifications, ...likeNotifications, ...reportNotifications]
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .slice(0, 50)
            .map((item) => ({
                ...item,
                isLike: item.notif_type === "like",
                isReported: item.notif_type === "reported"
            }));

        const unread = notifications.find((n) => !n.is_read);
        if (unread && req.query.list !== "1") {
            if (unread.notif_type === "like") {
                await pool.execute("UPDATE comment_reactions SET is_read = 1 WHERE id = ?", [unread.id]);
            } else if (unread.notif_type === "reported") {
                await pool.execute("UPDATE comment_reports SET author_read = 1 WHERE id = ?", [unread.id]);
            } else {
                await pool.execute("INSERT IGNORE INTO reply_notification_reads (user_id, reply_id) VALUES (?, ?)", [req.session.user.id, unread.id]);
            }
            return res.redirect(`/user/novel/${unread.novel_id}#comment-${unread.target_id}`);
        }
        if (replyNotifications.length) {
            await pool.execute(
                `INSERT IGNORE INTO reply_notification_reads (user_id, reply_id)
                 SELECT ?, id FROM comments WHERE parent_id IS NOT NULL AND user_id <> ? AND is_removed = 0`,
                [req.session.user.id, req.session.user.id]
            );
        }
        await pool.execute(
            `UPDATE comment_reactions cr JOIN comments c ON c.id = cr.comment_id SET cr.is_read = 1 WHERE c.user_id = ? AND cr.is_read = 0`,
            [req.session.user.id]
        );
        await pool.execute(
            `UPDATE comment_reports crp JOIN comments c ON c.id = crp.comment_id SET crp.author_read = 1 WHERE c.user_id = ? AND crp.author_read = 0`,
            [req.session.user.id]
        );
        res.locals.unreadRepliesCount = 0;
        res.render("users/notifications", { title: "Replies & Notifications", role: "user", nav: "user-nav", notifications });
    } catch (err) {
        console.error("Load notifications error:", err);
        res.status(500).send("Could not load notifications");
    }
});

app.get("/user/activity", checkRole(["user", "admin"]), async (req, res) => {
    try {
        const [activity] = await pool.execute(`SELECT n.id AS novel_id, n.title, ra.read_at FROM reading_activity ra JOIN novels n ON n.id = ra.novel_id WHERE ra.user_id = ? ORDER BY ra.read_at DESC LIMIT 100`, [req.session.user.id]);
        res.render("users/activity", { title: "Aktivitas Membaca", role: "user", nav: "user-nav", activity });
    } catch (err) {
        console.error("Load reading activity error:", err);
        res.status(500).send("Gagal memuat aktivitas membaca");
    }
});





async function ensureNovelAndCommentColumns() {
    try {
        const [novelCols] = await pool.query("SHOW COLUMNS FROM novels LIKE 'chapter_title'");
        if (!novelCols.length) {
            await pool.query("ALTER TABLE novels ADD COLUMN chapter_title VARCHAR(255) NULL AFTER chapter");
        }
        const [categoryCols] = await pool.query("SHOW COLUMNS FROM novels LIKE 'category'");
        if (!categoryCols.length) {
            await pool.query("ALTER TABLE novels ADD COLUMN category VARCHAR(100) NULL DEFAULT 'General' AFTER title");
        }
        const [parentCols] = await pool.query("SHOW COLUMNS FROM comments LIKE 'parent_id'");
        if (!parentCols.length) {
            await pool.query("ALTER TABLE comments ADD COLUMN parent_id INT NULL AFTER novel_id");
        }
        const [readCols] = await pool.query("SHOW COLUMNS FROM comments LIKE 'is_read'");
        if (!readCols.length) {
            await pool.query("ALTER TABLE comments ADD COLUMN is_read TINYINT(1) NOT NULL DEFAULT 0 AFTER parent_id");
        }
        const [replyToCols] = await pool.query("SHOW COLUMNS FROM comments LIKE 'reply_to_id'");
        if (!replyToCols.length) {
            await pool.query("ALTER TABLE comments ADD COLUMN reply_to_id INT NULL AFTER parent_id");
        }
        await pool.query(`
            CREATE TABLE IF NOT EXISTS reply_notification_reads (
                user_id INT NOT NULL,
                reply_id INT NOT NULL,
                read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, reply_id)
            )
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS novel_likes (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                novel_id INT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uniq_user_novel_like (user_id, novel_id)
            )
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS comment_reactions (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                comment_id INT NOT NULL,
                reaction ENUM('like', 'dislike') NOT NULL,
                is_read TINYINT(1) NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uniq_user_comment_reaction (user_id, comment_id)
            )
        `);
        const [reactionReadCols] = await pool.query("SHOW COLUMNS FROM comment_reactions LIKE 'is_read'");
        if (!reactionReadCols.length) {
            await pool.query("ALTER TABLE comment_reactions ADD COLUMN is_read TINYINT(1) NOT NULL DEFAULT 0 AFTER reaction");
        }
        const [reportReasonCols] = await pool.query("SHOW COLUMNS FROM comment_reports LIKE 'reason'");
        if (reportReasonCols.length && String(reportReasonCols[0].Type || "").toLowerCase().startsWith("enum") && !String(reportReasonCols[0].Type).includes("emotional_damage")) {
            await pool.query("ALTER TABLE comment_reports MODIFY COLUMN reason VARCHAR(64) NOT NULL");
        }
        const [reportAuthorReadCols] = await pool.query("SHOW COLUMNS FROM comment_reports LIKE 'author_read'");
        if (!reportAuthorReadCols.length) {
            await pool.query("ALTER TABLE comment_reports ADD COLUMN author_read TINYINT(1) NOT NULL DEFAULT 0");
        }
    } catch (err) {
        console.warn("Could not verify schema columns:", err.message);
    }
}

ensureNovelAndCommentColumns();

app.use((err, req, res, next) => {
    console.error("Unhandled server error:", err);
    if (res.headersSent) return next(err);
    res.status(500).send("Internal Server Error");
});

app.listen(port,"0.0.0.0", () => {
    console.log(`Server running on http://localhost:${port}`);
});
