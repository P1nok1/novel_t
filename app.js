import express from 'express'  //temanya const app = express ()
import { engine } from 'express-handlebars' // app.engine('handlebars', engine()),,mapp.set('view engine' , 'handlebars')
import session from "express-session"
import path from 'path' //import file static
import pool from './db.js' // demannya di db js
import bcrypt from 'bcryptjs'//menganmankan password di hash
import dotenv from 'dotenv'//fungsi meload configurasi dari .env
import { fileURLToPath } from 'url'
import multer from 'multer'

dotenv.config() //isi askses ke file .env untuk mengakses configurasi di file .env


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
const port = process.env.PORT

app.set('view engine', 'handlebars')
app.set('views', './views')
app.use(express.static("public"))
app.use(express.urlencoded({
    extended: true
}))


// tambahkan pembaca partials file -> partials = file kecil2 yang berguna seperti lego
// untuk membvangun menu, web , dan utilitas
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
app.engine('handlebars', engine({
    extname: '.handlebars',
    layoutsDir: path.join(__dirname, 'views/layouts'),
    partialsDir: [
        path.join(__dirname, 'views/admin'),
        path.join(__dirname, 'views/user'),
        path.join(__dirname, 'views/users'),
        path.join(__dirname, 'views/cashier'),
        path.join(__dirname, 'views/warehouse'),
    ],
    defaultLayout: 'main',
    helpers: {
        eq: (a, b) => a == b,
        novelMarkdown
    }
}))

app.set('view engine', 'handlebars')
app.set('views', './views')


app.use(express.urlencoded({ extended: true }));
app.use(express.json());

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

app.use((req, res, next) => {
    res.locals.user = req.session?.user || null;
    next();
});

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'uploads/');
    },
    filename: (req, file, cb) => {
        const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, unique + path.extname(file.originalname));
    }
});



const upload = multer({ storage });
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));


function requireAuth(req, res, next) { // middleware
    if (!req.session || !req.session.user) {
        return res.redirect("/login") // kalau belom login balikin usernya ke halaman login
    }

    next()
}

function checkRole(role) {
    return async (req, res, next) => {
        if (!req.session || !req.session.user) return res.redirect("/login");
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
// 2. Login route
app.get("/login", (req, res) => {
    if (req.session?.user) {
        return res.redirect(req.session.user.role === "admin" ? "/admin" : "/user/novel");
    }
    res.render("login", { title: "Login" });
});
// Handle Login POST
app.post("/login", async (req, res, next) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) {
            return res.status(400).send("Username dan password wajib diisi!");
        }

        const [rows] = await pool.query(
            "SELECT * FROM users WHERE username = ? OR email = ? LIMIT 1",
            [username, username]
        );

        if (rows.length === 0) {
            return res.status(401).send("Username atau password salah!");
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
                } else if (user.role === 'user') {
                    return res.redirect('/user');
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


// 3. Register route
app.get("/register", (req, res) => {
    res.render("register", { title: "Register" });
});

app.post("/register", async (req, res) => {
    try {
        const { username, password } = req.body;
        // Basic validation
        if (!username || !password) {
            return res.status(400).send("Username and password are required.");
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
        const clauses = [];
        const params = [];
        if (status === "active") clauses.push("c.is_removed = 0");
        if (status === "removed") clauses.push("c.is_removed = 1");
        if (status === "reported") clauses.push("EXISTS (SELECT 1 FROM comment_reports rp WHERE rp.comment_id = c.id AND rp.status = 'pending')");
        if (q) {
            clauses.push("(c.content LIKE ? OR u.username LIKE ? OR n.title LIKE ?)");
            const term = `%${q}%`;
            params.push(term, term, term);
        }
        const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
        const [comments] = await pool.execute(`SELECT c.id, c.user_id, c.novel_id, c.content, c.created_at, c.updated_at, c.is_removed, c.removal_reason, u.username, n.title AS novel_title,
            (SELECT COUNT(*) FROM comment_reports rp WHERE rp.comment_id = c.id AND rp.status = 'pending') AS pending_reports
            FROM comments c JOIN users u ON u.id = c.user_id JOIN novels n ON n.id = c.novel_id ${where} ORDER BY pending_reports DESC, c.created_at DESC`, params);
        const [reports] = await pool.execute(`SELECT rp.id, rp.comment_id, CASE rp.reason
            WHEN 'hate_speech' THEN 'Hate speech' WHEN 'illegal_content' THEN 'Illegal content'
            WHEN 'offensive_language' THEN 'Offensive language' WHEN 'personal_attack' THEN 'Personal attack'
            WHEN 'misleading_information' THEN 'Misleading information' WHEN 'repetitive_promotion' THEN 'Repetitive promotion'
            ELSE CONCAT(UPPER(LEFT(REPLACE(rp.reason, '_', ' '), 1)), SUBSTRING(REPLACE(rp.reason, '_', ' '), 2)) END AS reason,
            rp.details, rp.created_at, ru.username AS reporter_name, c.content, cu.username AS comment_author, n.title AS novel_title
            FROM comment_reports rp JOIN comments c ON c.id = rp.comment_id JOIN users ru ON ru.id = rp.user_id JOIN users cu ON cu.id = c.user_id JOIN novels n ON n.id = c.novel_id
            WHERE rp.status = 'pending' ORDER BY rp.created_at ASC`);
        const [history] = await pool.execute(`SELECT h.comment_id, h.action, h.reason, h.content_snapshot, h.created_at, u.username AS admin_name
            FROM comment_moderation_history h JOIN users u ON u.id = h.admin_id ORDER BY h.created_at DESC LIMIT 50`);
        res.render("admin/manage-comments", { title: "Comment moderation", role: "admin", nav: "admin-nav", comments, reports, history, q, status, isCommentPage: true });
    } catch (err) {
        console.error("Load comment moderation error:", err);
        res.status(500).send("Could not load comment moderation. Apply migrations/comment_moderation.sql first.");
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
        await connection.execute("DELETE FROM comment_reports WHERE comment_id = ?", [commentId]);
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
            SELECT n.id, n.title, n.synopsis, n.status, n.created_at, u.username AS author_name
            FROM novels n LEFT JOIN users u ON u.id = n.user_id ORDER BY n.created_at DESC
        `);
        res.render("admin/manage-novel", { title: "My Novel", role: "admin", nav: "admin-nav", isNovelPage: true, novels });
    } catch (err) {
        console.error("Error fetching novels:", err);
        res.status(500).send("Gagal memuat daftar novel");
    }
});

app.post("/admin/novel/manage", checkRole("admin"), async (req, res) => {
    try {
        const title = String(req.body.title || "").trim();
        const synopsis = String(req.body.synopsis || "").trim();
        const content = String(req.body.content || "").trim();
        const status = req.body.status === "published" ? "published" : "draft";
        if (!title || !content) return res.status(400).send("Judul dan isi novel wajib diisi");
        await pool.execute(
            "INSERT INTO novels (user_id, chapter, title, synopsis, content, image_url, status) VALUES (?, 1, ?, ?, ?, ?, ?)",
            [req.session.user.id, title, synopsis || null, content, String(req.body.image_url || "").trim() || null, status]
        );
        res.redirect("/admin/novel/manage");
    } catch (err) {
        console.error("Create novel error:", err);
        res.status(500).send("Gagal menyimpan novel");
    }
});

app.get("/admin/novel/:id/edit", checkRole("admin"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("ID novel tidak valid");
        const [[editingNovel]] = await pool.execute("SELECT id, title, synopsis, content, image_url, status FROM novels WHERE id = ?", [novelId]);
        if (!editingNovel) return res.status(404).send("Novel tidak ditemukan");
        const [novels] = await pool.execute("SELECT id, title, synopsis, status, created_at, (SELECT username FROM users WHERE users.id = novels.user_id) AS author_name FROM novels ORDER BY created_at DESC");
        res.render("admin/manage-novel", { title: "Edit Novel", role: "admin", nav: "admin-nav", isNovelPage: true, novels, editingNovel });
    } catch (err) {
        console.error("Load novel editor error:", err);
        res.status(500).send("Gagal membuka editor novel");
    }
});

app.post("/admin/novel/:id/edit", checkRole("admin"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const title = String(req.body.title || "").trim();
        const synopsis = String(req.body.synopsis || "").trim();
        const content = String(req.body.content || "").trim();
        const imageUrl = String(req.body.image_url || "").trim() || null;
        const status = req.body.status === "published" ? "published" : "draft";
        if (!Number.isSafeInteger(novelId) || novelId <= 0 || !title || !content) return res.status(400).send("Judul dan isi novel wajib diisi");
        await pool.execute("UPDATE novels SET title = ?, synopsis = ?, content = ?, image_url = ?, status = ? WHERE id = ?", [title, synopsis || null, content, imageUrl, status, novelId]);
        res.redirect("/admin/novel/manage");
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

app.get("/user", checkRole("user"), (req, res) => res.redirect("/user/novel"));
app.get("/user/novel", checkRole("user"), async (req, res) => {
    try {
        const [novels] = await pool.execute(`SELECT n.id, n.title, n.synopsis, n.image_url, n.created_at, EXISTS(SELECT 1 FROM bookmarks b WHERE b.novel_id = n.id AND b.user_id = ?) AS is_bookmarked FROM novels n WHERE n.status = 'published' ORDER BY n.created_at DESC`, [req.session.user.id]);
        res.render("users/home", { title: "Novel Terbaru", role: "user", nav: "user-nav", novels });
    } catch (err) {
        console.error("Load published novels error:", err);
        res.status(500).send("Gagal memuat novel");
    }
});
app.get("/user/novel/:id", checkRole("user"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const [[novel]] = await pool.execute(`SELECT n.id, n.title, n.synopsis, n.content, n.image_url, n.created_at, u.username AS author_name FROM novels n LEFT JOIN users u ON u.id = n.user_id WHERE n.id = ? AND n.status = 'published'`, [novelId]);
        if (!novel) return res.status(404).send("Novel tidak ditemukan");
        await pool.execute("INSERT INTO reading_activity (user_id, novel_id) VALUES (?, ?)", [req.session.user.id, novelId]);
        const [[bookmark]] = await pool.execute("SELECT id FROM bookmarks WHERE user_id = ? AND novel_id = ?", [req.session.user.id, novelId]);
        const [[previousNovel]] = await pool.execute("SELECT id, title FROM novels WHERE status = 'published' AND id < ? ORDER BY id DESC LIMIT 1", [novelId]);
        const [[nextNovel]] = await pool.execute("SELECT id, title FROM novels WHERE status = 'published' AND id > ? ORDER BY id ASC LIMIT 1", [novelId]);
        const [comments] = await pool.execute(`SELECT c.id, c.user_id, c.content, c.created_at, c.updated_at, (c.updated_at > c.created_at) AS was_edited, c.is_removed, c.removal_reason, (c.user_id = ?) AS is_mine, u.username FROM comments c JOIN users u ON u.id = c.user_id WHERE c.novel_id = ? ORDER BY c.created_at DESC`, [req.session.user.id, novelId]);
        res.render("users/novel", { title: novel.title, role: "user", nav: "user-nav", novel, isBookmarked: Boolean(bookmark), previousNovel, nextNovel, comments, reportSubmitted: req.query.reported === "1" });
    } catch (err) {
        console.error("Read novel error:", err);
        res.status(500).send("Gagal membuka novel");
    }
});
app.post("/user/novel/:id/comments", checkRole("user"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const content = String(req.body.content || "").trim();
        if (!Number.isSafeInteger(novelId) || novelId <= 0) return res.status(400).send("Invalid novel");
        if (!content || content.length > 5000) return res.status(400).send("Comment must be between 1 and 5000 characters");
        const [[novel]] = await pool.execute("SELECT id FROM novels WHERE id = ? AND status = 'published'", [novelId]);
        if (!novel) return res.status(404).send("Novel not found");
        await pool.execute("INSERT INTO comments (user_id, novel_id, content) VALUES (?, ?, ?)", [req.session.user.id, novelId, content]);
        res.redirect(`/user/novel/${novelId}#comments`);
    } catch (err) {
        console.error("Post novel comment error:", err);
        res.status(500).send("Could not save comment");
    }
});

app.post("/user/comments/:id/edit", checkRole("user"), async (req, res) => {
    const commentId = Number(req.params.id);
    const content = String(req.body.content || "").trim();
    if (!Number.isSafeInteger(commentId) || commentId <= 0 || !content || content.length > 5000) return res.status(400).send("Comment must be between 1 and 5,000 characters.");
    const [[comment]] = await pool.execute("SELECT novel_id FROM comments WHERE id = ? AND user_id = ? AND is_removed = 0", [commentId, req.session.user.id]);
    if (!comment) return res.status(404).send("Your active comment was not found.");
    await pool.execute("UPDATE comments SET content = ? WHERE id = ? AND user_id = ? AND is_removed = 0", [content, commentId, req.session.user.id]);
    res.redirect(`/user/novel/${comment.novel_id}#comments`);
});

app.post("/user/comments/:id/delete", checkRole("user"), async (req, res) => {
    const commentId = Number(req.params.id);
    if (!Number.isSafeInteger(commentId) || commentId <= 0) return res.status(400).send("Invalid comment.");
    const [[comment]] = await pool.execute("SELECT novel_id FROM comments WHERE id = ? AND user_id = ? AND is_removed = 0", [commentId, req.session.user.id]);
    if (!comment) return res.status(404).send("Your active comment was not found.");
    await pool.execute("UPDATE comments SET is_removed = 1, removal_reason = 'Deleted by the author.' WHERE id = ? AND user_id = ?", [commentId, req.session.user.id]);
    res.redirect(`/user/novel/${comment.novel_id}#comments`);
});

app.post("/user/comments/:id/report", checkRole("user"), async (req, res) => {
    const commentId = Number(req.params.id);
    const reason = String(req.body.reason || "");
    const details = String(req.body.details || "").trim();
    const allowedReasons = ["spam", "scam", "harassment", "threats", "hate_speech", "illegal_content", "offensive_language", "personal_attack", "misleading_information", "repetitive_promotion", "other"];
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

app.post("/user/novel/:id/bookmark", checkRole("user"), async (req, res) => {
    try {
        const novelId = Number(req.params.id);
        const [[novel]] = await pool.execute("SELECT id FROM novels WHERE id = ? AND status = 'published'", [novelId]);
        if (!novel) return res.status(404).send("Novel tidak ditemukan");
        const [[existing]] = await pool.execute("SELECT id FROM bookmarks WHERE user_id = ? AND novel_id = ?", [req.session.user.id, novelId]);
        if (existing) await pool.execute("DELETE FROM bookmarks WHERE id = ?", [existing.id]);
        else await pool.execute("INSERT INTO bookmarks (user_id, novel_id) VALUES (?, ?)", [req.session.user.id, novelId]);
        res.redirect(req.get("referer") || "/user/novel");
    } catch (err) {
        console.error("Bookmark update error:", err);
        res.status(500).send("Gagal memperbarui bookmark");
    }
});
app.get("/user/bookmarks", checkRole("user"), async (req, res) => {
    try {
        const [bookmarks] = await pool.execute(`SELECT n.id, n.title, n.synopsis, n.image_url, b.created_at FROM bookmarks b JOIN novels n ON n.id = b.novel_id WHERE b.user_id = ? AND n.status = 'published' ORDER BY b.created_at DESC`, [req.session.user.id]);
        res.render("users/bookmarks", { title: "Bookmark Saya", role: "user", nav: "user-nav", bookmarks });
    } catch (err) {
        console.error("Load bookmarks error:", err);
        res.status(500).send("Gagal memuat bookmark");
    }
});
app.get("/user/activity", checkRole("user"), async (req, res) => {
    try {
        const [activity] = await pool.execute(`SELECT n.id AS novel_id, n.title, ra.read_at FROM reading_activity ra JOIN novels n ON n.id = ra.novel_id WHERE ra.user_id = ? ORDER BY ra.read_at DESC LIMIT 100`, [req.session.user.id]);
        res.render("users/activity", { title: "Aktivitas Membaca", role: "user", nav: "user-nav", activity });
    } catch (err) {
        console.error("Load reading activity error:", err);
        res.status(500).send("Gagal memuat aktivitas membaca");
    }
});





app.listen(port, () => {
    console.log("tess ganti 1")
    console.log(`Server running on http://localhost:${port}`)
})
