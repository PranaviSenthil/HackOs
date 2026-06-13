const http = require('http');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

// Load environment variables from .env file
try {
    const dotenvPath = path.join(__dirname, '.env');
    if (fs.existsSync(dotenvPath)) {
        const envConfig = fs.readFileSync(dotenvPath, 'utf-8');
        envConfig.split(/\r?\n/).forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return;
            const match = trimmed.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
            if (match) {
                const key = match[1];
                let value = match[2] || '';
                if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
                else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
                process.env[key] = value.trim();
            }
        });
    }
} catch (e) {
    console.error('Failed to parse .env file:', e);
}

let port = 3000;

const MIME_TYPES = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.json': 'application/json'
};

// Helper to interact with Supabase REST API using service role key (bypassing RLS)
async function supabaseFetch(endpoint, options = {}) {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseServiceKey) {
        throw new Error('Supabase credentials missing in backend environment variables.');
    }

    const url = `${supabaseUrl}/rest/v1/${endpoint}`;
    const headers = {
        'apikey': supabaseServiceKey,
        'Authorization': `Bearer ${supabaseServiceKey}`,
        'Content-Type': 'application/json',
        ...options.headers
    };

    const response = await fetch(url, {
        ...options,
        headers
    });

    if (!response.ok) {
        const text = await response.text();
        throw new Error(`Supabase API error (${response.status}): ${text}`);
    }

    return response;
}

// Helper to read JSON request bodies
function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(body || '{}'));
            } catch (err) {
                reject(err);
            }
        });
        req.on('error', err => reject(err));
    });
}

// POST /api/send-otp handler
async function handleSendOtp(req, res) {
    try {
        const { email } = await readJsonBody(req);
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Please enter a valid email address.' }));
            return;
        }

        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        const resendApiKey = process.env.RESEND_API_KEY;

        if (!supabaseServiceKey || supabaseServiceKey.includes('YOUR_SUPABASE_SERVICE_ROLE_KEY')) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ 
                success: false, 
                message: 'Supabase Service Role Key is not configured in backend .env file.' 
            }));
            return;
        }

        // 1. Check cooldown and rate limit from otp_requests
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        let requests = [];
        try {
            const resp = await supabaseFetch(`otp_requests?email=eq.${encodeURIComponent(email)}&requested_at=gte.${oneHourAgo}&order=requested_at.desc`);
            requests = await resp.json();
        } catch (dbErr) {
            console.error('Database read error on otp_requests:', dbErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ 
                success: false, 
                message: 'Database query error. Please ensure the required Supabase SQL tables were created.' 
            }));
            return;
        }

        // Check Cooldown (60 seconds)
        if (requests.length > 0) {
            const lastRequest = requests[0];
            const timePassed = Date.now() - new Date(lastRequest.requested_at).getTime();
            if (timePassed < 60000) {
                const waitSeconds = Math.ceil((60000 - timePassed) / 1000);
                res.writeHead(429, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ 
                    success: false, 
                    message: `Please wait ${waitSeconds} seconds before requesting another code.` 
                }));
                return;
            }
        }

        // Check Rate Limit (5 requests per hour)
        if (requests.length >= 5) {
            res.writeHead(429, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ 
                success: false, 
                message: 'Hourly verification limit reached (max 5 requests per hour). Please try again later.' 
            }));
            return;
        }

        // 2. Generate OTP
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

        // 3. Log OTP request and store code
        try {
            // Log request timestamp
            await supabaseFetch('otp_requests', {
                method: 'POST',
                body: JSON.stringify({ email, requested_at: new Date().toISOString() })
            });

            // Delete any existing codes for this email to avoid duplicates
            await supabaseFetch(`otp_codes?email=eq.${encodeURIComponent(email)}`, {
                method: 'DELETE'
            });

            // Insert new code
            await supabaseFetch('otp_codes', {
                method: 'POST',
                body: JSON.stringify({ email, otp, expires_at: expiresAt })
            });
        } catch (dbErr) {
            console.error('Database write error during OTP storage:', dbErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Failed to record verification code in database.' }));
            return;
        }

        // 4. Send email via Resend API
        if (!resendApiKey || resendApiKey.includes('YOUR_RESEND_API_KEY')) {
            console.log(`\n======================================================`);
            console.log(`[DEV MODE] OTP Generated for ${email}: ${otp}`);
            console.log(`======================================================\n`);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ 
                success: true, 
                message: '[Dev Mode] Verification code generated (logged in console).' 
            }));
            return;
        }

        try {
            const resendResp = await fetch('https://api.resend.com/emails', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${resendApiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    from: 'HackOS <onboarding@resend.dev>',
                    to: [email],
                    subject: 'Your HackOS Verification Code',
                    html: `
                        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
                            <h2 style="color: #4f46e5; margin-bottom: 20px;">HackOS Verification</h2>
                            <p>Here is your 6-digit verification code to sign in to HackOS:</p>
                            <div style="font-size: 32px; font-weight: bold; letter-spacing: 4px; padding: 15px; background-color: #f8fafc; border-radius: 6px; text-align: center; margin: 20px 0; color: #1e293b;">
                                ${otp}
                            </div>
                            <p style="color: #64748b; font-size: 14px;">This code will expire in 5 minutes.</p>
                            <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
                            <p style="color: #94a3b8; font-size: 12px;">If you did not request this code, you can safely ignore this email.</p>
                        </div>
                    `
                })
            });

            if (!resendResp.ok) {
                const errText = await resendResp.text();
                throw new Error(`Resend HTTP ${resendResp.status}: ${errText}`);
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: 'Verification code sent successfully!' }));
        } catch (mailErr) {
            console.error('Mail sending error via Resend:', mailErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Failed to deliver verification email.' }));
        }
    } catch (err) {
        console.error('Error in send-otp route:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Internal server error.' }));
    }
}

// POST /api/verify-otp handler
async function handleVerifyOtp(req, res) {
    try {
        const { email, otp } = await readJsonBody(req);
        if (!email || !otp) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Email and OTP code are required.' }));
            return;
        }

        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

        if (!supabaseServiceKey || supabaseServiceKey.includes('YOUR_SUPABASE_SERVICE_ROLE_KEY')) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ 
                success: false, 
                message: 'Supabase Service Role Key is not configured in backend .env file.' 
            }));
            return;
        }

        // 1. Check if matching OTP exists for this email
        let records = [];
        try {
            const resp = await supabaseFetch(`otp_codes?email=eq.${encodeURIComponent(email)}&otp=eq.${encodeURIComponent(otp)}`);
            records = await resp.json();
        } catch (dbErr) {
            console.error('Database read error checking codes:', dbErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Database lookup failed.' }));
            return;
        }

        if (records.length === 0) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid verification code.' }));
            return;
        }

        const record = records[0];

        // 2. Check if expired
        if (new Date(record.expires_at).getTime() < Date.now()) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Verification code has expired. Please request a new one.' }));
            return;
        }

        // 3. Create or login user in public.users table
        try {
            const userResp = await supabaseFetch(`users?email=eq.${encodeURIComponent(email)}`);
            const users = await userResp.json();
            let isFirstTime = true;

            if (users.length === 0) {
                // Register new user
                await supabaseFetch('users', {
                    method: 'POST',
                    body: JSON.stringify({ email })
                });
            } else if (users[0].password_hash) {
                isFirstTime = false;
            }

            // 4. Delete the OTP code
            await supabaseFetch(`otp_codes?id=eq.${record.id}`, {
                method: 'DELETE'
            });

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ 
                success: true, 
                message: 'Email verified successfully!', 
                isFirstTime: isFirstTime,
                user: { email } 
            }));
        } catch (dbErr) {
            console.error('Database write error logging in user:', dbErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Failed to establish user profile.' }));
        }
    } catch (err) {
        console.error('Error in verify-otp route:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Internal server error.' }));
    }
}

// POST /api/set-password handler
async function handleSetPassword(req, res) {
    try {
        const { email, password } = await readJsonBody(req);
        if (!email || !password || password.length < 6) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Password must be at least 6 characters long.' }));
            return;
        }

        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!supabaseServiceKey || supabaseServiceKey.includes('YOUR_SUPABASE_SERVICE_ROLE_KEY')) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Supabase Service Role Key is not configured.' }));
            return;
        }

        // Generate bcrypt hash
        const salt = bcrypt.genSaltSync(10);
        const passwordHash = bcrypt.hashSync(password, salt);

        // Update user row with password_hash
        try {
            await supabaseFetch(`users?email=eq.${encodeURIComponent(email)}`, {
                method: 'PATCH',
                body: JSON.stringify({ password_hash: passwordHash })
            });

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: 'Password set successfully!' }));
        } catch (dbErr) {
            console.error('Database write error setting password:', dbErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Failed to save password in database. Verify password_hash column exists.' }));
        }
    } catch (err) {
        console.error('Error in set-password route:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Internal server error.' }));
    }
}

// POST /api/login handler
async function handleLogin(req, res) {
    try {
        const { email, password } = await readJsonBody(req);
        if (!email || !password) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Email and password are required.' }));
            return;
        }

        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!supabaseServiceKey || supabaseServiceKey.includes('YOUR_SUPABASE_SERVICE_ROLE_KEY')) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Supabase Service Role Key is not configured.' }));
            return;
        }

        // Fetch user from users table
        let users = [];
        try {
            const resp = await supabaseFetch(`users?email=eq.${encodeURIComponent(email)}`);
            users = await resp.json();
        } catch (dbErr) {
            console.error('Database read error checking login credentials:', dbErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Database query failed.' }));
            return;
        }

        if (users.length === 0 || !users[0].password_hash) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid email or password.' }));
            return;
        }

        const user = users[0];

        // Compare password hash
        const passwordMatch = bcrypt.compareSync(password, user.password_hash);
        if (!passwordMatch) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Invalid email or password.' }));
            return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
            success: true, 
            message: 'Logged in successfully!', 
            user: { email: user.email } 
        }));
    } catch (err) {
        console.error('Error in login route:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Internal server error.' }));
    }
}

const server = http.createServer((req, res) => {
    console.log(`${req.method} ${req.url}`);
    
    // API Routes routing
    if (req.url === '/api/send-otp' && req.method === 'POST') {
        handleSendOtp(req, res);
        return;
    }
    
    if (req.url === '/api/verify-otp' && req.method === 'POST') {
        handleVerifyOtp(req, res);
        return;
    }

    if (req.url === '/api/set-password' && req.method === 'POST') {
        handleSetPassword(req, res);
        return;
    }

    if (req.url === '/api/login' && req.method === 'POST') {
        handleLogin(req, res);
        return;
    }

    // Normalize URL and handle default route for static assets
    let filePath = req.url === '/' ? '/index.html' : req.url;
    filePath = path.join(__dirname, filePath);
    
    // Safety check to prevent directory traversal
    if (!filePath.startsWith(__dirname)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
    }
    
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    
    fs.readFile(filePath, (err, content) => {
        if (err) {
            if (err.code === 'ENOENT') {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('404 Not Found');
            } else {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end(`Server Error: ${err.code}`);
            }
        } else {
            res.writeHead(200, { 'Content-Type': contentType });
            res.end(content, 'utf-8');
        }
    });
});

function startServer(portToTry) {
    server.listen(portToTry, () => {
        console.log(`\n======================================================`);
        console.log(` HackOS Verification Server is running!`);
        console.log(` Access locally at: http://localhost:${portToTry}`);
        console.log(`======================================================\n`);
    });
}

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.log(`Port ${port} is in use, trying next port...`);
        port++;
        startServer(port);
    } else {
        console.error('Server error:', err);
    }
});

startServer(port);
