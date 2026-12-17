// app.js
require('dotenv').config();

const express = require('express');
const session = require('express-session');
const expressLayouts = require('express-ejs-layouts');
const mongoose = require('mongoose');
const path = require('path');
const { MongoStore } = require('connect-mongo');
const methodOverride = require('method-override');
const isProduction = process.env.NODE_ENV === 'production';

// Em produção, não permitir inicialização com configurações inseguras ou locais.
if (isProduction && !process.env.MONGO_URI) {
    throw new Error('MONGO_URI não está configurada no ambiente de produção.');
}

if (isProduction && !process.env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET não está configurada no ambiente de produção.');
}

if (isProduction && (!process.env.AVALIADOR_PIN_SECRET || process.env.AVALIADOR_PIN_SECRET.length < 32)) {
    throw new Error('AVALIADOR_PIN_SECRET precisa estar configurada com pelo menos 32 caracteres em produção.');
}

const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/avaliafeiras';

// Importa função auxiliar
const { formatarDatasParaInput } = require('./utils/helpers');

const app = express();

// =====================
// Conexão com MongoDB
// =====================
mongoose.connect(mongoUri)
    .then(() => console.log('🟢 MongoDB conectado com sucesso!'))
    .catch(err => console.error('🔴 Erro ao conectar ao MongoDB:', err));

// =====================
// Configuração do MongoDB Session Store
// =====================
const store = MongoStore.create({
    mongoUrl: mongoUri,
    collectionName: 'sessions',
    ttl: 60 * 60 * 24
});

store.on('error', function(error) {
    console.error('Erro no MongoDB Session Store:', error);
});

// =====================
// Configuração da View Engine (EJS + Layouts)
// =====================
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('layout', 'layouts/public');
app.set('trust proxy', 1);

// =====================
// Middlewares Essenciais
// =====================
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// =====================
// Configuração da Sessão
// =====================
app.use(session({
    secret: process.env.SESSION_SECRET || 'chave-local-apenas-para-desenvolvimento',
    resave: false,
    saveUninitialized: false,
    store: store,
    cookie: {
        maxAge: 24 * 60 * 60 * 1000,  // 1 dia
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? 'none' : 'lax'
    }
}));

// Token CSRF por sessão, disponibilizado aos formulários EJS.
const { garantirTokenCsrf } = require('./utils/csrf');
app.use(garantirTokenCsrf);

// =====================
// Flash messages e variáveis globais
// =====================
app.use((req, res, next) => {
    // Implementação local do flash para evitar a API depreciada util.isArray
    // utilizada internamente pela dependência connect-flash.
    req.flash = function(tipo, mensagem) {
        if (!req.session._flashMessages) {
            req.session._flashMessages = {};
        }

        if (arguments.length === 0) {
            const mensagens = req.session._flashMessages;
            req.session._flashMessages = {};
            return mensagens;
        }

        if (arguments.length === 1) {
            const mensagens = req.session._flashMessages[tipo] || [];
            delete req.session._flashMessages[tipo];
            return mensagens;
        }

        if (!req.session._flashMessages[tipo]) {
            req.session._flashMessages[tipo] = [];
        }

        req.session._flashMessages[tipo].push(mensagem);
        return req.session._flashMessages[tipo].length;
    };

    next();
});
app.use((req, res, next) => {
    res.locals.success_msg = req.flash('success_msg');
    res.locals.error_msg = req.flash('error_msg');
    res.locals.error = req.flash('error');
    res.locals.adminEscola = req.session.adminEscola || null;
    res.locals.isSuperAdmin = !!req.session.superAdminId;
    next();
});

// =====================
// Outros Middlewares
// =====================
app.use(methodOverride('_method'));
app.use(expressLayouts);

// Funções auxiliares globais para templates
app.locals.formatarDatasParaInput = formatarDatasParaInput;

// =====================
// Rotas
// =====================
const publicRoutes = require('./routes/public');
const superadminRoutes = require('./routes/superadmin');
const adminRoutes = require('./routes/admin');
const convitesAvaliadoresRoutes = require('./routes/convitesAvaliadores');
const avaliadorRoutes = require('./routes/avaliador');
const preCadastroRoutes = require('./routes/preCadastro');
const respostaConviteAvaliadorRoutes = require('./routes/respostaConviteAvaliador');
const suporteRoutes = require('./routes/suporte'); // ✅ NOVA ROTA
const demoRoutes = require('./routes/demo');

app.use('/', publicRoutes);
app.use('/', respostaConviteAvaliadorRoutes);
app.use('/', demoRoutes);
app.use(preCadastroRoutes); 
app.use('/superadmin', superadminRoutes);
app.use('/admin', adminRoutes);
app.use('/admin', convitesAvaliadoresRoutes);
app.use('/avaliador', avaliadorRoutes);
app.use('/suporte', suporteRoutes); // ✅ ATIVA A ROTA DO TIRA-DÚVIDAS

// =====================
// Inicialização do Servidor
// =====================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`🚀 Servidor rodando em http://localhost:${PORT} (${process.env.NODE_ENV || 'development'} mode)`);
});
