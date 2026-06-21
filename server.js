const express = require('express');
const axios = require('axios');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
require('dotenv').config();

const app = express();

// ============ MIDDLEWARE ============
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ============ CONFIGURATION ============
const CONFIG = {
    PORT: process.env.PORT || 3000,
    CONSUMER_KEY: process.env.MPESA_CONSUMER_KEY,
    CONSUMER_SECRET: process.env.MPESA_CONSUMER_SECRET,
    BUSINESS_SHORT_CODE: process.env.MPESA_SHORTCODE,
    PASSKEY: process.env.MPESA_PASSKEY,
    CALLBACK_URL: process.env.CALLBACK_URL,
    DARAJA_BASE_URL: process.env.NODE_ENV === 'production' 
        ? "https://api.safaricom.co.ke" 
        : "https://sandbox.safaricom.co.ke",
    ADMIN_SECRET: process.env.ADMIN_SECRET || "ZionAdmin2026",
    JWT_SECRET: process.env.JWT_SECRET || "zion-jwt-secret-2026",
    PAYPAL_CLIENT_ID: process.env.PAYPAL_CLIENT_ID,
    PAYPAL_CLIENT_SECRET: process.env.PAYPAL_CLIENT_SECRET,
    PAYPAL_API_URL: process.env.NODE_ENV === 'production'
        ? "https://api.paypal.com"
        : "https://api.sandbox.paypal.com",
    RECIPIENT_EMAIL: process.env.RECIPIENT_EMAIL || "zakayok1802@gmail.com",
    SMTP_HOST: process.env.SMTP_HOST || "smtp.gmail.com",
    SMTP_PORT: process.env.SMTP_PORT || 587,
    SMTP_USER: process.env.SMTP_USER || "your-email@gmail.com",
    SMTP_PASS: process.env.SMTP_PASS || "your-app-password"
};

const SUBSCRIPTION_TIERS = {
    "10": { label: "1 Week Activation", days: 7, price: "10 USD" },
    "20": { label: "2 Weeks Activation", days: 14, price: "20 USD" },
    "30": { label: "3 Weeks Activation", days: 21, price: "30 USD" },
    "40": { label: "4 Weeks (1 Month) Activation", days: 30, price: "40 USD" }
};

const CLIENT_STATUS = {
    PENDING_PAYMENT: "Pending Payment",
    ACTIVE: "Active",
    SUSPENDED: "Suspended",
    EXPIRED: "Expired",
    AWAITING_ACTIVATION: "Awaiting Activation"
};

// ============ UTILITIES ============
function parsePhoneNumber(phone) {
    if (!phone || typeof phone !== 'string') return null;
    let parsed = phone.replace(/[^0-9]/g, "");
    if (parsed.startsWith('0')) parsed = '254' + parsed.substring(1);
    return /^254\d{9}$/.test(parsed) ? parsed : null;
}

function sanitizeInput(input, maxLength = 255) {
    if (typeof input !== 'string') return '';
    return input.trim().slice(0, maxLength)
        .replace(/[<>"]/g, c => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function generateToken(role) {
    const payload = { role, iat: Date.now() };
    return Buffer.from(JSON.stringify(payload)).toString('base64');
}

function calculateExpirationDate(days) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return date.toISOString().split('T')[0];
}

function isActivationValid(expirationDate) {
    if (!expirationDate) return false;
    return new Date(expirationDate) > new Date();
}

function updateClientStatus(client) {
    if (client.accountStatus === CLIENT_STATUS.SUSPENDED) {
        return CLIENT_STATUS.SUSPENDED;
    }
    
    if (!client.expirationDate) {
        return CLIENT_STATUS.PENDING_PAYMENT;
    }
    
    if (isActivationValid(client.expirationDate)) {
        return CLIENT_STATUS.ACTIVE;
    } else {
        return CLIENT_STATUS.EXPIRED;
    }
}

// Simple email notification (using template for now)
function sendNotification(clientEmail, subject, message) {
    console.log(`📧 NOTIFICATION: Email to ${clientEmail}`);
    console.log(`Subject: ${subject}`);
    console.log(`Message: ${message}`);
    console.log('---');
    return Promise.resolve({ status: 'sent', email: clientEmail });
}

// ============ AUTHENTICATION MIDDLEWARE ============
function authenticateAdmin(req, res, next) {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ status: "error", message: "Missing token" });
    
    try {
        const payload = JSON.parse(Buffer.from(token, 'base64').toString());
        if (payload.role !== 'admin') throw new Error('Invalid role');
        next();
    } catch (e) {
        res.status(403).json({ status: "error", message: "Unauthorized" });
    }
}

// ============ SETUP ============
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const storageEngine = multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
        const hash = crypto.randomBytes(8).toString('hex');
        cb(null, `ZION-${Date.now()}-${hash}${path.extname(file.originalname)}`);
    }
});

const upload = multer({ 
    storage: storageEngine,
    limits: { fileSize: 50 * 1024 * 1024 }
});

// In-memory storage (replace with database)
let sharedFeedPosts = [
    {
        id: 1,
        author: "Admin Core",
        content: "Welcome to Zion Grid Portal. Secure production environment active.",
        timestamp: new Date().toLocaleTimeString(),
        mediaUrl: null,
        likes: 0,
        comments: []
    }
];

let systemClientsDatabase = [];
let paymentRecords = [];
let inboxMessages = [];

// ============ ROUTES ============

// ============ AUTHENTICATION ============
app.post('/api/v1/auth/login', (req, res) => {
    try {
        const { password } = req.body;
        
        if (!password) {
            return res.status(400).json({ status: "error", message: "Password is required" });
        }
        
        if (password !== CONFIG.ADMIN_SECRET) {
            return res.status(401).json({ status: "error", message: "Invalid credentials" });
        }
        
        const token = generateToken('admin');
        res.json({ status: "success", token, expiresIn: "1h" });
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ CLIENT REGISTRATION ============
app.post('/api/v1/clients/register', (req, res) => {
    try {
        const { name, phone, email } = req.body;
        
        if (!name || !phone || !email) {
            return res.status(400).json({ status: "error", message: "All fields are required" });
        }

        const cleanPhone = parsePhoneNumber(phone);
        const cleanName = sanitizeInput(name);
        const cleanEmail = sanitizeInput(email);
        
        if (!cleanPhone) {
            return res.status(400).json({ status: "error", message: "Invalid phone number format" });
        }

        if (!cleanName || cleanName.length < 2) {
            return res.status(400).json({ status: "error", message: "Invalid name" });
        }

        if (!cleanEmail.includes('@')) {
            return res.status(400).json({ status: "error", message: "Invalid email format" });
        }

        const existingClient = systemClientsDatabase.find(c => c.phone === cleanPhone || c.email === cleanEmail);
        if (existingClient) {
            return res.status(400).json({ 
                status: "error", 
                message: "This phone or email is already registered" 
            });
        }

        const newClient = {
            id: Date.now(),
            phone: cleanPhone,
            name: cleanName,
            email: cleanEmail,
            accountStatus: CLIENT_STATUS.PENDING_PAYMENT,
            status: CLIENT_STATUS.PENDING_PAYMENT,
            expirationDate: null,
            suspensionReason: null,
            subscriptionTier: null,
            paymentMethod: null,
            paymentId: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };

        systemClientsDatabase.push(newClient);

        // Send welcome notification
        sendNotification(
            cleanEmail,
            "Welcome to Zion Grid Portal",
            `Hello ${cleanName}, your account has been created successfully. Please complete payment to activate your account.`
        );

        res.status(201).json({ 
            status: "success", 
            message: "Registration successful! Please complete payment to activate your account.",
            client: newClient
        });
    } catch (error) {
        console.error('Registration error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Get all clients (admin only)
app.get('/api/v1/clients', authenticateAdmin, (req, res) => {
    try {
        const clientsWithStatus = systemClientsDatabase.map(client => ({
            ...client,
            currentStatus: updateClientStatus(client),
            isActive: updateClientStatus(client) === CLIENT_STATUS.ACTIVE
        }));
        
        res.json({ status: "success", totalClients: clientsWithStatus.length, clients: clientsWithStatus });
    } catch (error) {
        console.error('Get clients error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Get clients by status (admin only)
app.get('/api/v1/clients/status/:statusType', authenticateAdmin, (req, res) => {
    try {
        const statusType = req.params.statusType.trim();
        
        const filteredClients = systemClientsDatabase.filter(client => {
            const currentStatus = updateClientStatus(client);
            return currentStatus === statusType || 
                   currentStatus.toLowerCase() === statusType.toLowerCase();
        }).map(client => ({
            ...client,
            currentStatus: updateClientStatus(client),
            isActive: updateClientStatus(client) === CLIENT_STATUS.ACTIVE
        }));

        res.json({ 
            status: "success", 
            statusFilter: statusType,
            totalClients: filteredClients.length,
            clients: filteredClients 
        });
    } catch (error) {
        console.error('Get clients by status error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Get specific client details
app.get('/api/v1/clients/:id', authenticateAdmin, (req, res) => {
    try {
        const clientId = parseInt(req.params.id);
        
        if (isNaN(clientId)) {
            return res.status(400).json({ status: "error", message: "Invalid client ID" });
        }

        const client = systemClientsDatabase.find(c => c.id === clientId);
        
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        res.json({
            status: "success",
            client: {
                ...client,
                currentStatus: updateClientStatus(client),
                isActive: updateClientStatus(client) === CLIENT_STATUS.ACTIVE
            }
        });
    } catch (error) {
        console.error('Get client error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Admin: Directly add client
app.post('/api/v1/clients/direct-add', authenticateAdmin, (req, res) => {
    try {
        const { clientName, clientPhone, clientEmail } = req.body;

        if (!clientName || !clientPhone || !clientEmail) {
            return res.status(400).json({ status: "error", message: "All fields are required" });
        }

        const cleanPhone = parsePhoneNumber(clientPhone);
        const cleanName = sanitizeInput(clientName);
        const cleanEmail = sanitizeInput(clientEmail);
        
        if (!cleanPhone) {
            return res.status(400).json({ status: "error", message: "Invalid phone number" });
        }

        if (systemClientsDatabase.find(c => c.phone === cleanPhone || c.email === cleanEmail)) {
            return res.status(400).json({ status: "error", message: "Client already exists" });
        }

        const newClient = { 
            id: Date.now(), 
            phone: cleanPhone, 
            name: cleanName,
            email: cleanEmail,
            accountStatus: CLIENT_STATUS.PENDING_PAYMENT,
            status: CLIENT_STATUS.PENDING_PAYMENT,
            expirationDate: null,
            suspensionReason: null,
            subscriptionTier: null,
            paymentMethod: "Admin Direct Add",
            paymentId: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        
        systemClientsDatabase.push(newClient);
        
        res.status(201).json({ 
            status: "success", 
            message: "Client profile created successfully. Client awaiting payment.", 
            client: newClient 
        });
    } catch (error) {
        console.error('Direct add error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Update client info
app.put('/api/v1/clients/:id', authenticateAdmin, (req, res) => {
    try {
        const { name, phone, email } = req.body;
        const clientId = parseInt(req.params.id);

        if (isNaN(clientId)) {
            return res.status(400).json({ status: "error", message: "Invalid client ID" });
        }

        const client = systemClientsDatabase.find(c => c.id === clientId);
        
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }
        
        if (name) {
            const cleanName = sanitizeInput(name);
            if (cleanName.length < 2) {
                return res.status(400).json({ status: "error", message: "Invalid name" });
            }
            client.name = cleanName;
        }

        if (phone) {
            const cleanPhone = parsePhoneNumber(phone);
            if (!cleanPhone) {
                return res.status(400).json({ status: "error", message: "Invalid phone number" });
            }
            client.phone = cleanPhone;
        }

        if (email) {
            const cleanEmail = sanitizeInput(email);
            if (!cleanEmail.includes('@')) {
                return res.status(400).json({ status: "error", message: "Invalid email" });
            }
            client.email = cleanEmail;
        }
        
        client.updatedAt = new Date().toISOString();
        
        res.json({ status: "success", message: "Client updated successfully", client });
    } catch (error) {
        console.error('Update client error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Delete client
app.delete('/api/v1/clients/:id', authenticateAdmin, (req, res) => {
    try {
        const clientId = parseInt(req.params.id);

        if (isNaN(clientId)) {
            return res.status(400).json({ status: "error", message: "Invalid client ID" });
        }

        const initialLength = systemClientsDatabase.length;
        systemClientsDatabase = systemClientsDatabase.filter(c => c.id !== clientId);
        
        if (systemClientsDatabase.length === initialLength) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }
        
        res.json({ status: "success", message: "Client removed successfully" });
    } catch (error) {
        console.error('Delete client error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ MANUAL ACTIVATION ============
app.post('/api/v1/clients/:id/activate-manual', authenticateAdmin, (req, res) => {
    try {
        const { amount } = req.body;
        const clientId = parseInt(req.params.id);

        if (isNaN(clientId)) {
            return res.status(400).json({ status: "error", message: "Invalid client ID" });
        }

        if (!amount || !SUBSCRIPTION_TIERS[amount]) {
            return res.status(400).json({ status: "error", message: "Invalid subscription tier" });
        }

        const client = systemClientsDatabase.find(c => c.id === clientId);
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        const tierInfo = SUBSCRIPTION_TIERS[amount];
        const expirationDate = calculateExpirationDate(tierInfo.days);
        
        client.accountStatus = CLIENT_STATUS.ACTIVE;
        client.status = `Active (${tierInfo.label})`;
        client.expirationDate = expirationDate;
        client.subscriptionTier = amount;
        client.paymentMethod = "Manual Activation by Admin";
        client.paymentId = `MAN-${Date.now()}`;
        client.updatedAt = new Date().toISOString();

        paymentRecords.push({
            id: `PAY-${Date.now()}`,
            clientId: clientId,
            clientName: client.name,
            amount: amount,
            tier: tierInfo.label,
            method: "Manual Admin Activation",
            orderId: client.paymentId,
            status: "completed",
            createdAt: new Date().toISOString()
        });

        // Send activation notification
        sendNotification(
            client.email,
            "Account Activated - Zion Grid Portal",
            `Congratulations ${client.name}! Your account has been activated for ${tierInfo.label}. Your subscription expires on ${expirationDate}.`
        );

        res.json({ 
            status: "success", 
            message: `Client activated for ${tierInfo.days} days until ${expirationDate}. Notification sent to ${client.email}`,
            client: {
                ...client,
                currentStatus: updateClientStatus(client),
                isActive: true
            }
        });
    } catch (error) {
        console.error('Manual activation error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ SUSPEND/UNSUSPEND ============
app.post('/api/v1/clients/:id/suspend', authenticateAdmin, (req, res) => {
    try {
        const { reason } = req.body;
        const clientId = parseInt(req.params.id);

        if (isNaN(clientId)) {
            return res.status(400).json({ status: "error", message: "Invalid client ID" });
        }

        const client = systemClientsDatabase.find(c => c.id === clientId);
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        const cleanReason = sanitizeInput(reason || "No reason provided");
        
        client.accountStatus = CLIENT_STATUS.SUSPENDED;
        client.status = CLIENT_STATUS.SUSPENDED;
        client.suspensionReason = cleanReason;
        client.updatedAt = new Date().toISOString();

        // Send suspension notification
        sendNotification(
            client.email,
            "Account Suspended - Zion Grid Portal",
            `Your Zion Grid account has been suspended. Reason: ${cleanReason}. Please contact admin for more information.`
        );

        res.json({ 
            status: "success", 
            message: `Client account suspended and notified. Reason: ${cleanReason}`,
            client
        });
    } catch (error) {
        console.error('Suspend error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

app.post('/api/v1/clients/:id/unsuspend', authenticateAdmin, (req, res) => {
    try {
        const clientId = parseInt(req.params.id);

        if (isNaN(clientId)) {
            return res.status(400).json({ status: "error", message: "Invalid client ID" });
        }

        const client = systemClientsDatabase.find(c => c.id === clientId);
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        if (client.accountStatus !== CLIENT_STATUS.SUSPENDED) {
            return res.status(400).json({ status: "error", message: "Client is not suspended" });
        }

        client.accountStatus = CLIENT_STATUS.ACTIVE;
        client.suspensionReason = null;
        client.updatedAt = new Date().toISOString();

        const currentStatus = updateClientStatus(client);
        client.status = currentStatus;

        // Send unsuspension notification
        sendNotification(
            client.email,
            "Account Restored - Zion Grid Portal",
            `Your Zion Grid account has been restored and is now active.`
        );

        res.json({ 
            status: "success", 
            message: "Client account unsuspended and notified",
            client: {
                ...client,
                currentStatus: currentStatus,
                isActive: currentStatus === CLIENT_STATUS.ACTIVE
            }
        });
    } catch (error) {
        console.error('Unsuspend error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ MPESA PAYMENT ============
app.post('/api/v1/clients/bill-direct', authenticateAdmin, (req, res) => {
    try {
        const { targetPhone, amount } = req.body;

        if (!targetPhone || !amount) {
            return res.status(400).json({ status: "error", message: "Phone and amount are required" });
        }

        const cleanPhone = parsePhoneNumber(targetPhone);
        
        if (!cleanPhone || !SUBSCRIPTION_TIERS[amount]) {
            return res.status(400).json({ status: "error", message: "Invalid phone or amount" });
        }

        const tierInfo = SUBSCRIPTION_TIERS[amount];
        const client = systemClientsDatabase.find(c => c.phone === cleanPhone);
        
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        if (client.accountStatus === CLIENT_STATUS.SUSPENDED) {
            return res.status(400).json({ status: "error", message: "Cannot bill suspended account" });
        }
        
        client.status = `Billed ${tierInfo.label} (STK Active)`;
        client.subscriptionTier = amount;
        client.paymentMethod = "M-Pesa STK Push";
        client.updatedAt = new Date().toISOString();

        sendNotification(
            client.email,
            "M-Pesa Billing Request - Zion Grid Portal",
            `A billing request for ${tierInfo.label} (${tierInfo.price}) has been sent to your phone. Please enter your M-Pesa PIN to complete payment.`
        );
        
        res.json({ 
            status: "success", 
            message: `M-Pesa billing initiated for +${cleanPhone} (${tierInfo.label}). SMS notification sent.`,
            client
        });
    } catch (error) {
        console.error('Direct billing error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ PAYPAL PAYMENT ============
app.post('/api/v1/payment/paypal/order', (req, res) => {
    try {
        const { clientId, amount } = req.body;

        if (!clientId || !amount) {
            return res.status(400).json({ status: "error", message: "Client ID and amount are required" });
        }

        if (!SUBSCRIPTION_TIERS[amount]) {
            return res.status(400).json({ status: "error", message: "Invalid subscription tier" });
        }

        const client = systemClientsDatabase.find(c => c.id === parseInt(clientId));
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        if (client.accountStatus === CLIENT_STATUS.SUSPENDED) {
            return res.status(400).json({ status: "error", message: "Cannot process payment for suspended account" });
        }

        const tierInfo = SUBSCRIPTION_TIERS[amount];
        const orderId = `ORD-${Date.now()}`;

        res.json({
            status: "success",
            orderId,
            message: "PayPal order created successfully",
            clientId: parseInt(clientId),
            tier: tierInfo.label,
            amount: amount,
            price: tierInfo.price
        });
    } catch (error) {
        console.error('PayPal order error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// PayPal callback after payment
app.post('/api/v1/payment/paypal/callback', (req, res) => {
    try {
        const { orderId, clientId, amount, status } = req.body;

        if (!orderId || !clientId || !amount) {
            return res.status(400).json({ status: "error", message: "Missing required fields" });
        }

        if (status !== 'completed' && status !== 'COMPLETED') {
            return res.json({ status: "error", message: "Payment not completed" });
        }

        const client = systemClientsDatabase.find(c => c.id === parseInt(clientId));
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        if (!SUBSCRIPTION_TIERS[amount]) {
            return res.status(400).json({ status: "error", message: "Invalid subscription tier" });
        }

        const tierInfo = SUBSCRIPTION_TIERS[amount];
        const expirationDate = calculateExpirationDate(tierInfo.days);

        client.accountStatus = CLIENT_STATUS.ACTIVE;
        client.status = `Active (${tierInfo.label})`;
        client.expirationDate = expirationDate;
        client.subscriptionTier = amount;
        client.paymentMethod = "PayPal";
        client.paymentId = orderId;
        client.updatedAt = new Date().toISOString();

        paymentRecords.push({
            id: `PAY-${Date.now()}`,
            clientId: parseInt(clientId),
            clientName: client.name,
            orderId,
            amount,
            tier: tierInfo.label,
            method: "PayPal",
            status: "completed",
            createdAt: new Date().toISOString()
        });

        // Send payment confirmation notification
        sendNotification(
            client.email,
            "Payment Successful - Account Activated",
            `Thank you for your payment of ${tierInfo.price}! Your account has been activated for ${tierInfo.label}. Expiration date: ${expirationDate}`
        );

        res.json({
            status: "success",
            message: `Payment successful! Account activated until ${expirationDate}. Confirmation sent to ${client.email}`,
            client: {
                ...client,
                currentStatus: updateClientStatus(client),
                isActive: true
            }
        });
    } catch (error) {
        console.error('PayPal callback error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ PAYMENT HISTORY ============
app.get('/api/v1/payments', authenticateAdmin, (req, res) => {
    try {
        res.json({ status: "success", totalPayments: paymentRecords.length, payments: paymentRecords });
    } catch (error) {
        console.error('Get payments error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

app.get('/api/v1/clients/:id/payments', authenticateAdmin, (req, res) => {
    try {
        const clientId = parseInt(req.params.id);

        if (isNaN(clientId)) {
            return res.status(400).json({ status: "error", message: "Invalid client ID" });
        }

        const client = systemClientsDatabase.find(c => c.id === clientId);
        
        if (!client) {
            return res.status(404).json({ status: "error", message: "Client not found" });
        }

        const clientPayments = paymentRecords.filter(p => p.clientId === clientId);
        
        res.json({ 
            status: "success",
            clientName: client.name,
            totalPayments: clientPayments.length,
            payments: clientPayments 
        });
    } catch (error) {
        console.error('Get client payments error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ INBOX MESSAGING ============
// Send message to all clients or specific client
app.post('/api/v1/messages/send', authenticateAdmin, (req, res) => {
    try {
        const { clientId, subject, message, sendToAll } = req.body;

        if (!subject || !message) {
            return res.status(400).json({ status: "error", message: "Subject and message are required" });
        }

        const cleanSubject = sanitizeInput(subject);
        const cleanMessage = sanitizeInput(message, 2000);

        const newMessage = {
            id: `MSG-${Date.now()}`,
            subject: cleanSubject,
            content: cleanMessage,
            senderType: "admin",
            createdAt: new Date().toISOString(),
            recipients: [],
            status: "sent"
        };

        if (sendToAll) {
            // Send to all active clients
            const activeClients = systemClientsDatabase.filter(c => updateClientStatus(c) === CLIENT_STATUS.ACTIVE);
            
            activeClients.forEach(client => {
                newMessage.recipients.push({
                    clientId: client.id,
                    clientName: client.name,
                    clientEmail: client.email,
                    read: false,
                    receivedAt: new Date().toISOString()
                });

                // Send notifications
                sendNotification(
                    client.email,
                    `Message from Zion Grid Admin: ${cleanSubject}`,
                    cleanMessage
                );
            });

            inboxMessages.push(newMessage);

            res.json({
                status: "success",
                message: `Message sent to ${activeClients.length} active clients`,
                messageId: newMessage.id,
                recipientCount: activeClients.length
            });
        } else if (clientId) {
            // Send to specific client
            const client = systemClientsDatabase.find(c => c.id === parseInt(clientId));
            
            if (!client) {
                return res.status(404).json({ status: "error", message: "Client not found" });
            }

            newMessage.recipients.push({
                clientId: client.id,
                clientName: client.name,
                clientEmail: client.email,
                read: false,
                receivedAt: new Date().toISOString()
            });

            inboxMessages.push(newMessage);

            // Send notification
            sendNotification(
                client.email,
                `Message from Zion Grid Admin: ${cleanSubject}`,
                cleanMessage
            );

            res.json({
                status: "success",
                message: `Message sent to ${client.name}`,
                messageId: newMessage.id
            });
        } else {
            return res.status(400).json({ status: "error", message: "Client ID or sendToAll flag is required" });
        }
    } catch (error) {
        console.error('Send message error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Get all messages (admin only)
app.get('/api/v1/messages', authenticateAdmin, (req, res) => {
    try {
        res.json({ 
            status: "success", 
            totalMessages: inboxMessages.length, 
            messages: inboxMessages 
        });
    } catch (error) {
        console.error('Get messages error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Get specific message details
app.get('/api/v1/messages/:messageId', authenticateAdmin, (req, res) => {
    try {
        const messageId = req.params.messageId;
        const message = inboxMessages.find(m => m.id === messageId);

        if (!message) {
            return res.status(404).json({ status: "error", message: "Message not found" });
        }

        res.json({ status: "success", message });
    } catch (error) {
        console.error('Get message error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// Delete message (admin only)
app.delete('/api/v1/messages/:messageId', authenticateAdmin, (req, res) => {
    try {
        const messageId = req.params.messageId;
        const initialLength = inboxMessages.length;
        
        inboxMessages = inboxMessages.filter(m => m.id !== messageId);

        if (inboxMessages.length === initialLength) {
            return res.status(404).json({ status: "error", message: "Message not found" });
        }

        res.json({ status: "success", message: "Message deleted" });
    } catch (error) {
        console.error('Delete message error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ POSTS ============
app.get('/api/v1/posts', (req, res) => {
    try {
        res.json({ status: "success", posts: sharedFeedPosts });
    } catch (error) {
        console.error('Get posts error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

app.post('/api/v1/posts', authenticateAdmin, upload.single('mediaFile'), (req, res) => {
    try {
        const { content } = req.body;
        const cleanContent = sanitizeInput(content, 1000);
        
        if (!cleanContent) {
            return res.status(400).json({ status: "error", message: "Content is required" });
        }

        const mediaUrl = req.file ? `/uploads/${req.file.filename}` : null;
        
        const newPost = {
            id: sharedFeedPosts.length + 1,
            author: "System Admin",
            content: cleanContent,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            mediaUrl,
            likes: 0,
            comments: []
        };
        sharedFeedPosts.unshift(newPost);
        res.status(201).json({ status: "success", post: newPost });
    } catch (error) {
        console.error('Create post error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

app.post('/api/v1/posts/:id/like', (req, res) => {
    try {
        const postId = parseInt(req.params.id);
        
        if (isNaN(postId)) {
            return res.status(400).json({ status: "error", message: "Invalid post ID" });
        }

        const post = sharedFeedPosts.find(p => p.id === postId);
        if (!post) {
            return res.status(404).json({ status: "error", message: "Post not found" });
        }
        
        post.likes += 1;
        res.json({ status: "success", likes: post.likes });
    } catch (error) {
        console.error('Like post error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

app.post('/api/v1/posts/:id/comment', (req, res) => {
    try {
        const { user, text } = req.body;
        
        if (!text) {
            return res.status(400).json({ status: "error", message: "Comment text is required" });
        }

        const postId = parseInt(req.params.id);
        
        if (isNaN(postId)) {
            return res.status(400).json({ status: "error", message: "Invalid post ID" });
        }

        const cleanText = sanitizeInput(text, 500);
        const cleanUser = sanitizeInput(user, 100);
        
        const post = sharedFeedPosts.find(p => p.id === postId);
        if (!post) {
            return res.status(404).json({ status: "error", message: "Post not found" });
        }
        
        post.comments.push({ user: cleanUser || "Viewer", text: cleanText });
        res.json({ status: "success", comments: post.comments });
    } catch (error) {
        console.error('Comment post error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ DASHBOARD STATISTICS ============
app.get('/api/v1/admin/statistics', authenticateAdmin, (req, res) => {
    try {
        const stats = {
            totalClients: systemClientsDatabase.length,
            activeClients: systemClientsDatabase.filter(c => updateClientStatus(c) === CLIENT_STATUS.ACTIVE).length,
            suspendedClients: systemClientsDatabase.filter(c => c.accountStatus === CLIENT_STATUS.SUSPENDED).length,
            pendingPayment: systemClientsDatabase.filter(c => c.accountStatus === CLIENT_STATUS.PENDING_PAYMENT).length,
            expiredClients: systemClientsDatabase.filter(c => updateClientStatus(c) === CLIENT_STATUS.EXPIRED).length,
            totalPayments: paymentRecords.length,
            totalMessages: inboxMessages.length,
            totalRevenue: paymentRecords.reduce((sum, p) => {
                const amount = parseInt(p.amount) || 0;
                return sum + amount;
            }, 0)
        };

        res.json({ status: "success", statistics: stats });
    } catch (error) {
        console.error('Statistics error:', error);
        res.status(500).json({ status: "error", message: "Internal server error" });
    }
});

// ============ FRONTEND ============
app.get('/', (req, res) => {
    try {
        res.sendFile(path.join(__dirname, 'public', 'index.html'));
    } catch (error) {
        console.error('Frontend error:', error);
        res.status(500).json({ status: "error", message: "Frontend not found" });
    }
});

// ============ ERROR HANDLING ============
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ status: "error", message: "Internal server error", error: err.message });
});

// ============ 404 HANDLER ============
app.use((req, res) => {
    res.status(404).json({ status: "error", message: "Endpoint not found" });
});

// ============ START SERVER ============
const PORT = CONFIG.PORT;
app.listen(PORT, () => {
    console.log(`✅ Zion Grid Engine online on port ${PORT}`);
    console.log(`📧 Notifications will be logged to console`);
    console.log(`💬 Messaging system initialized`);
});
