import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';

const app = express();
const port = process.env.PORT || 5000;
const client = new MongoClient(
    `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASSWORD}@cluster0.kctcobi.mongodb.net/`
);

// middleware
app.use(express.json());
app.use(cors());

export async function connectToMongoDB() {
    try {
        await client.connect();
        console.log('You successfully connected to MongoDB!');
        return client;
    } catch (err) {
        console.dir(err);
    }
}

const connectDB = await connectToMongoDB();
const database = connectDB.db('hireloop-db');
const users = database.collection('user');
const stripeBilling = database.collection('stripeBilling');
const jobs = database.collection('job');
const companies = database.collection('company');
const applications = database.collection('application');

const RECRUITER_PLANS = {
    free: { label: 'Free', activeJobLimit: 3 },
    growth: { label: 'Growth', activeJobLimit: 10 },
    enterprise: { label: 'Enterprise', activeJobLimit: 50 },
};

const SEEKER_PLANS = {
    free: { label: 'Free', monthlyApplicationLimit: 3 },
    pro: { label: 'Pro', monthlyApplicationLimit: 30 },
    premium: { label: 'Premium', monthlyApplicationLimit: Infinity },
};

const JOB_TYPES = ['full-time', 'part-time', 'remote', 'contract', 'internship'];
const JOB_STATUSES = ['active', 'draft', 'closed'];
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR'];
const APPLICATION_STATUSES = [
    'applied',
    'under-review',
    'shortlisted',
    'rejected',
    'offered',
];
const PUBLIC_JOB_PAGE_SIZE = 9;

function isRecruiterPlan(value) {
    return typeof value === 'string' && Object.hasOwn(RECRUITER_PLANS, value);
}

function isSeekerPlan(value) {
    return typeof value === 'string' && Object.hasOwn(SEEKER_PLANS, value);
}

function getStartOfMonth() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function idVariants(id) {
    const values = [id];

    if (typeof id === 'string' && ObjectId.isValid(id)) {
        values.push(new ObjectId(id));
    }

    return values;
}

function idFilter(id) {
    return { _id: { $in: idVariants(id) } };
}

function recruiterFilter(recruiterId) {
    return { recruiterId: { $in: idVariants(recruiterId) } };
}

function jobFilter(recruiterId, jobId) {
    return { ...idFilter(jobId), ...recruiterFilter(recruiterId) };
}

function companyFilter(recruiterId) {
    const variants = idVariants(recruiterId);

    return {
        $or: [
            { ownerId: { $in: variants } },
            { recruiterId: { $in: variants } },
            { userId: { $in: variants } },
        ],
    };
}

function trimmed(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function toNumberOrNull(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }

    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }

    return null;
}

function toIsoDate(value) {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }

    if (typeof value === 'string' || typeof value === 'number') {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }

    return null;
}

function normalizeCompanyStatus(value) {
    return value === 'pending' || value === 'approved' || value === 'rejected'
        ? value
        : 'unknown';
}

function toJobType(value) {
    return JOB_TYPES.includes(value) ? value : 'full-time';
}

function toCurrency(value) {
    return CURRENCIES.includes(value) ? value : 'USD';
}

function toApplicationStatus(value) {
    return APPLICATION_STATUSES.includes(value) ? value : 'applied';
}

function toJobLocation(value) {
    if (!value || typeof value !== 'object') {
        return { city: '', country: '', remote: false };
    }

    return {
        city: trimmed(value.city),
        country: trimmed(value.country),
        remote: value.remote === true,
    };
}

function toJobSalary(value) {
    if (!value || typeof value !== 'object') {
        return null;
    }

    const min = toNumberOrNull(value.min);
    const max = toNumberOrNull(value.max);

    if (min === null && max === null) {
        return null;
    }

    return { min, max, currency: toCurrency(value.currency) };
}

function toJobCompanyName(value) {
    if (typeof value === 'string') {
        return value.trim() || null;
    }

    if (value && typeof value === 'object') {
        return trimmed(value.name) || null;
    }

    return null;
}

function queryValue(value) {
    return Array.isArray(value) ? value[0] : value;
}

function queryString(value) {
    const raw = queryValue(value);
    return typeof raw === 'string' ? raw.trim() : '';
}

function queryList(value) {
    const values = Array.isArray(value) ? value : [value];

    return [
        ...new Set(
            values
                .flatMap((item) => (typeof item === 'string' ? item.split(',') : []))
                .map((item) => item.trim())
                .filter(Boolean)
        ),
    ];
}

function queryNumber(value) {
    const raw = queryString(value);

    if (!raw) {
        return null;
    }

    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsRegex(value) {
    return { $regex: escapeRegExp(value), $options: 'i' };
}

function toText(value) {
    if (typeof value === 'string') {
        return value.trim();
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }

    return '';
}

function toPublicCompany(company, fallback = null) {
    const name = toText(company?.name) || toText(fallback?.name);

    if (!company && !name) {
        return null;
    }

    return {
        id: company?._id?.toString() ?? (fallback?.id ?? null),
        name: name || 'Company',
        industry: toText(company?.industry) || null,
        location: getCompanyLocation(company?.location),
        logo: toText(company?.logoUrl ?? company?.logo) || null,
        website: toText(company?.websiteUrl ?? company?.website) || null,
        employeeCount: toText(company?.employeeCount ?? company?.employees) || null,
        description: toText(company?.description ?? company?.about) || null,
        status: normalizeCompanyStatus(company?.status ?? fallback?.status),
    };
}

function toPublicJob(job, companyDoc) {
    const fallbackCompany =
        job.company && typeof job.company === 'object' ? job.company : null;
    const company = toPublicCompany(companyDoc, fallbackCompany);
    const deadline = toIsoDate(job.deadline);

    return {
        id: job._id.toString(),
        title: trimmed(job.title) || 'Untitled job',
        category: trimmed(job.category) || 'Other',
        type: toJobType(job.type),
        status: JOB_STATUSES.includes(job.status) ? job.status : 'draft',
        applicantsCount: toNumberOrNull(job.applicantsCount) ?? 0,
        createdAt: toIsoDate(job.createdAt) ?? '',
        deadline,
        isExpired: deadline ? new Date(deadline).getTime() < Date.now() : false,
        location: toJobLocation(job.location),
        salary: toJobSalary(job.salary),
        companyName: company?.name ?? toJobCompanyName(job.company),
        company,
        responsibilities: trimmed(job.responsibilities),
        requirements: trimmed(job.requirements),
        benefits: trimmed(job.benefits) || null,
    };
}

async function loadCompaniesForJobs(jobDocs) {
    const ids = [];
    const names = [];

    for (const job of jobDocs) {
        const company = job.company;

        if (!company || typeof company !== 'object') {
            continue;
        }

        const id = toText(company.id);
        if (id && ObjectId.isValid(id)) {
            ids.push(new ObjectId(id));
        }

        const name = toText(company.name);
        if (name) {
            names.push(name);
        }
    }

    if (ids.length === 0 && names.length === 0) {
        return { byId: new Map(), byName: new Map() };
    }

    const filters = [];

    if (ids.length > 0) {
        filters.push({ _id: { $in: ids } });
    }

    if (names.length > 0) {
        filters.push({ name: { $in: names } });
    }

    const docs = await companies.find({ $or: filters }).toArray();
    const byId = new Map();
    const byName = new Map();

    for (const doc of docs) {
        if (doc._id) {
            byId.set(doc._id.toString(), doc);
        }

        const name = toText(doc.name).toLowerCase();
        if (name) {
            byName.set(name, doc);
        }
    }

    return { byId, byName };
}

function findCompanyForJob(job, maps) {
    const company = job.company;

    if (!company || typeof company !== 'object') {
        return null;
    }

    const id = toText(company.id);
    if (id && maps.byId.has(id)) {
        return maps.byId.get(id);
    }

    const name = toText(company.name).toLowerCase();
    if (name && maps.byName.has(name)) {
        return maps.byName.get(name);
    }

    return null;
}

function buildPublicJobFilter(query) {
    const conditions = [{ status: 'active' }];
    const keyword = queryString(query.q);

    if (keyword) {
        const rx = containsRegex(keyword);
        conditions.push({
            $or: [
                { title: rx },
                { category: rx },
                { type: rx },
                { 'company.name': rx },
                { 'location.city': rx },
                { 'location.country': rx },
                { responsibilities: rx },
                { requirements: rx },
                { benefits: rx },
            ],
        });
    }

    const location = queryString(query.location);

    if (location) {
        const rx = containsRegex(location);
        conditions.push({
            $or: [
                { 'location.city': rx },
                { 'location.country': rx },
                { 'company.name': rx },
            ],
        });
    }

    const types = queryList(query.type).filter((type) => JOB_TYPES.includes(type));

    if (types.length > 0) {
        conditions.push({ type: { $in: types } });
    }

    const categories = queryList(query.category);

    if (categories.length > 0) {
        conditions.push({ category: { $in: categories } });
    }

    const remote = queryString(query.remote).toLowerCase();

    if (['true', '1', 'on', 'yes'].includes(remote)) {
        conditions.push({ 'location.remote': true });
    }

    const minSalary = queryNumber(query.minSalary);

    if (minSalary !== null && minSalary > 0) {
        conditions.push({
            $or: [
                { 'salary.min': { $gte: minSalary } },
                { 'salary.max': { $gte: minSalary } },
            ],
        });
    }

    const postedWithin = queryNumber(query.postedWithin);

    if (postedWithin !== null && postedWithin > 0) {
        conditions.push({
            createdAt: {
                $gte: new Date(
                    Date.now() - postedWithin * 24 * 60 * 60 * 1000
                ),
            },
        });
    }

    return conditions.length === 1 ? conditions[0] : { $and: conditions };
}

function getPublicJobSort(value) {
    switch (queryString(value)) {
        case 'oldest':
            return { createdAt: 1 };
        case 'salary-high':
            return { 'salary.max': -1, createdAt: -1 };
        case 'salary-low':
            return { 'salary.min': 1, createdAt: -1 };
        case 'title':
            return { title: 1, createdAt: -1 };
        default:
            return { createdAt: -1 };
    }
}

async function getPublicJobFacets() {
    const [categoryRows, typeRows, locationRows, remoteCount, total] =
        await Promise.all([
            jobs
                .aggregate([
                    { $match: { status: 'active' } },
                    { $group: { _id: '$category', count: { $sum: 1 } } },
                    { $sort: { count: -1, _id: 1 } },
                ])
                .toArray(),
            jobs
                .aggregate([
                    { $match: { status: 'active' } },
                    { $group: { _id: '$type', count: { $sum: 1 } } },
                    { $sort: { count: -1, _id: 1 } },
                ])
                .toArray(),
            jobs
                .aggregate([
                    {
                        $match: {
                            status: 'active',
                            'location.city': { $exists: true, $nin: ['', null] },
                        },
                    },
                    {
                        $group: {
                            _id: {
                                city: '$location.city',
                                country: '$location.country',
                            },
                            count: { $sum: 1 },
                        },
                    },
                    { $sort: { count: -1 } },
                    { $limit: 20 },
                ])
                .toArray(),
            jobs.countDocuments({ status: 'active', 'location.remote': true }),
            jobs.countDocuments({ status: 'active' }),
        ]);

    return {
        total,
        remoteCount,
        categories: categoryRows
            .map((row) => ({ value: toText(row._id), count: row.count }))
            .filter((row) => row.value),
        types: typeRows
            .map((row) => ({ value: toJobType(row._id), count: row.count }))
            .filter((row) => row.value),
        locations: locationRows
            .map((row) => ({
                value: [toText(row._id?.city), toText(row._id?.country)]
                    .filter(Boolean)
                    .join(', '),
                count: row.count,
            }))
            .filter((row) => row.value),
    };
}

async function getPublicStats() {
    const [
        activeJobs,
        registeredCompanyCount,
        hiringCompanyNames,
        seekerCount,
    ] = await Promise.all([
        jobs.countDocuments({ status: 'active' }),
        companies.countDocuments({
            $or: [{ status: 'approved' }, { status: { $exists: false } }],
        }),
        jobs.distinct('company.name', { status: 'active' }),
        users.countDocuments({ role: 'seeker' }),
    ]);

    const hiringCompanyCount = hiringCompanyNames.filter(Boolean).length;

    return {
        activeJobs,
        companies: Math.max(registeredCompanyCount, hiringCompanyCount),
        seekers: seekerCount,
    };
}

function toRecruiterJob(job) {
    if (job._id === undefined || job._id === null) {
        return null;
    }

    return {
        id: job._id.toString(),
        title: trimmed(job.title) || 'Untitled job',
        category: trimmed(job.category) || 'Other',
        type: toJobType(job.type),
        status: JOB_STATUSES.includes(job.status) ? job.status : 'draft',
        applicantsCount: toNumberOrNull(job.applicantsCount) ?? 0,
        createdAt: toIsoDate(job.createdAt) ?? '',
        deadline: toIsoDate(job.deadline),
        location: toJobLocation(job.location),
        salary: toJobSalary(job.salary),
        companyName: toJobCompanyName(job.company),
        responsibilities: trimmed(job.responsibilities),
        requirements: trimmed(job.requirements),
        benefits: trimmed(job.benefits) || null,
    };
}

function getCompanyLocation(value) {
    if (typeof value === 'string') {
        return value.trim() || null;
    }

    if (value && typeof value === 'object') {
        const parts = [value.city, value.country].filter(
            (part) => typeof part === 'string' && part.trim().length > 0
        );

        return parts.length > 0 ? parts.join(', ') : null;
    }

    return null;
}

function toRecruiterCompany(company) {
    if (!company) {
        return null;
    }

    const logoSource = company.logoUrl ?? company.logo;

    return {
        id: company._id?.toString() || trimmed(company.name) || 'Company',
        name: trimmed(company.name) || 'Company',
        industry: trimmed(company.industry) || null,
        location: getCompanyLocation(company.location),
        logo: trimmed(logoSource) || null,
        status: normalizeCompanyStatus(company.status),
    };
}

function buildJobCompany(company, companyName) {
    if (company) {
        return {
            id: company._id?.toString() ?? null,
            name: trimmed(company.name) || 'Company',
            status: normalizeCompanyStatus(company.status),
        };
    }

    return { id: null, name: companyName, status: null };
}

function readJobPayload(body) {
    const status = body?.status === 'draft' ? 'draft' : 'active';
    const location = body?.location ?? {};
    const salary = body?.salary;

    return {
        status,
        title: trimmed(body?.title),
        category: trimmed(body?.category),
        type: toJobType(body?.type),
        location: {
            city: trimmed(location.city),
            country: trimmed(location.country),
            remote: location.remote === true,
        },
        salary:
            salary && typeof salary === 'object'
                ? toJobSalary(salary)
                : null,
        deadline: body?.deadline ? new Date(body.deadline) : null,
        responsibilities: trimmed(body?.responsibilities),
        requirements: trimmed(body?.requirements),
        benefits: trimmed(body?.benefits) || null,
        companyName: trimmed(body?.companyName),
    };
}

function validateJobPayload(payload) {
    const fieldErrors = {};

    if (payload.title.length < 3) {
        fieldErrors.title = ['Job title must be at least 3 characters'];
    }

    if (!payload.category) {
        fieldErrors.category = ['Choose a job category'];
    }

    if (!payload.deadline || Number.isNaN(payload.deadline.getTime())) {
        fieldErrors.deadline = ['Choose an application deadline'];
    }

    if (payload.responsibilities.length < 20) {
        fieldErrors.responsibilities = [
            'Describe the responsibilities in at least 20 characters',
        ];
    }

    if (payload.requirements.length < 20) {
        fieldErrors.requirements = [
            'Describe the requirements in at least 20 characters',
        ];
    }

    if (Object.keys(fieldErrors).length > 0) {
        return fieldErrors;
    }

    return null;
}

async function getRecruiterPlan(recruiterId) {
    const user = await users.findOne(idFilter(recruiterId), {
        projection: { plan: 1 },
    });

    return isRecruiterPlan(user?.plan) ? user.plan : 'free';
}

async function getRecruiterCompany(recruiterId) {
    return companies.findOne(companyFilter(recruiterId));
}

async function getWorkspace(recruiterId) {
    const [plan, company, activeJobCount, totalJobCount] = await Promise.all([
        getRecruiterPlan(recruiterId),
        getRecruiterCompany(recruiterId),
        jobs.countDocuments({ ...recruiterFilter(recruiterId), status: 'active' }),
        jobs.countDocuments(recruiterFilter(recruiterId)),
    ]);

    const planDetails = RECRUITER_PLANS[plan];

    return {
        plan,
        planLabel: planDetails.label,
        activeJobLimit: planDetails.activeJobLimit,
        activeJobCount,
        totalJobCount,
        company: toRecruiterCompany(company),
    };
}

function planLimitMessage(plan) {
    const details = RECRUITER_PLANS[plan];
    return `You've reached the ${details.label} plan limit of ${details.activeJobLimit} active jobs. Save this role as a draft or upgrade your plan to publish it.`;
}

function companyBlockedMessage(company) {
    if (company?.status === 'pending') {
        return 'Your company is still awaiting approval. You can save this job as a draft in the meantime.';
    }

    return "Your company isn't approved to publish jobs yet. You can save this job as a draft in the meantime.";
}

async function checkPublishAllowed(recruiterId, { isPublishing }) {
    const company = await getRecruiterCompany(recruiterId);

    if (!isPublishing) {
        return { company };
    }

    if (company && company.status !== 'approved') {
        return { company, error: companyBlockedMessage(company) };
    }

    const [plan, activeJobCount] = await Promise.all([
        getRecruiterPlan(recruiterId),
        jobs.countDocuments({ ...recruiterFilter(recruiterId), status: 'active' }),
    ]);

    if (activeJobCount >= RECRUITER_PLANS[plan].activeJobLimit) {
        return { company, error: planLimitMessage(plan) };
    }

    return { company };
}

function requireApiSecret(req, res, next) {
    const expected = process.env.API_SECRET;

    if (!expected) {
        return res.status(500).json({ error: 'Server is missing API_SECRET.' });
    }

    if (req.get('x-api-secret') !== expected) {
        return res.status(401).json({ error: 'Unauthorized.' });
    }

    return next();
}

async function resolveRecruiter(req, res, next) {
    const userId = req.get('x-user-id');

    if (!userId) {
        return res.status(401).json({ error: 'Missing user id.' });
    }

    const user = await users.findOne(idFilter(userId));

    if (!user) {
        return res.status(401).json({ error: 'User not found.' });
    }

    if (user.role !== 'recruiter') {
        return res
            .status(403)
            .json({ error: 'Only recruiter accounts can manage jobs.' });
    }

    req.recruiter = {
        id: user._id.toString(),
        email: user.email,
        name: user.name,
        plan: isRecruiterPlan(user.plan) ? user.plan : 'free',
    };

    return next();
}

async function resolveSeeker(req, res, next) {
    const userId = req.get('x-user-id');

    if (!userId) {
        return res.status(401).json({ error: 'Missing user id.' });
    }

    const user = await users.findOne(idFilter(userId));

    if (!user) {
        return res.status(401).json({ error: 'User not found.' });
    }

    if (user.role !== 'seeker') {
        return res
            .status(403)
            .json({ error: 'Only job seeker accounts can apply to jobs.' });
    }

    req.seeker = {
        id: user._id.toString(),
        email: user.email,
        name: user.name,
        plan: isSeekerPlan(user.plan) ? user.plan : 'free',
    };

    return next();
}

const recruiterOnly = [requireApiSecret, resolveRecruiter];
const seekerOnly = [requireApiSecret, resolveSeeker];

function handleError(res, error) {
    console.error(error);
    return res
        .status(500)
        .json({ error: "We couldn't complete that request. Please try again." });
}

app.get('/', (req, res) => {
    res.send('Welcome to Hireloop !');
});

app.post('/billing/seeker-plan', requireApiSecret, async (req, res) => {
    try {
        const userId = trimmed(req.body?.userId);
        const plan = req.body?.plan;
        const customerId =
            req.body?.customerId === null ? null : trimmed(req.body?.customerId);
        const subscriptionId = trimmed(req.body?.subscriptionId);
        const subscriptionStatus = trimmed(req.body?.subscriptionStatus);
        const eventId = trimmed(req.body?.eventId);
        const eventCreated = req.body?.eventCreated;
        const validStatuses = [
            'active',
            'trialing',
            'past_due',
            'canceled',
            'unpaid',
            'incomplete',
            'incomplete_expired',
            'paused',
        ];

        if (
            !userId ||
            !isSeekerPlan(plan) ||
            !subscriptionId.startsWith('sub_') ||
            (customerId !== null && !customerId.startsWith('cus_')) ||
            !validStatuses.includes(subscriptionStatus) ||
            !eventId.startsWith('evt_') ||
            !Number.isSafeInteger(eventCreated) ||
            eventCreated <= 0 ||
            (plan !== 'free' &&
                !['active', 'trialing'].includes(subscriptionStatus)) ||
            (plan === 'free' &&
                ['active', 'trialing'].includes(subscriptionStatus))
        ) {
            return res.status(400).json({ error: 'Invalid seeker plan update.' });
        }

        const user = await users.findOne(idFilter(userId), {
            projection: { role: 1 },
        });

        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        if (user.role !== 'seeker') {
            return res
                .status(403)
                .json({ error: 'Only job seeker accounts can change this plan.' });
        }

        let updated = false;
        let stale = false;
        const session = client.startSession();

        try {
            await session.withTransaction(async () => {
                updated = false;
                stale = false;

                const billingState = await stripeBilling.findOne(
                    { _id: user._id.toString() },
                    { session }
                );

                if (
                    plan === 'free' &&
                    billingState?.stripeSubscriptionId &&
                    billingState.stripeSubscriptionId !== subscriptionId
                ) {
                    stale = true;
                    return;
                }

                if (
                    typeof billingState?.stripeEventCreated === 'number' &&
                    (billingState.stripeEventCreated > eventCreated ||
                        (billingState.stripeEventCreated === eventCreated &&
                            billingState.stripeEventId >= eventId))
                ) {
                    stale = true;
                    return;
                }

                const result = await users.updateOne(
                    { _id: user._id, role: 'seeker' },
                    { $set: { plan, updatedAt: new Date() } },
                    { session }
                );

                if (result.matchedCount !== 1) {
                    throw new Error('Seeker account disappeared during plan update.');
                }

                await stripeBilling.updateOne(
                    { _id: user._id.toString() },
                    {
                        $set: {
                            userId: user._id.toString(),
                            plan,
                            customerId,
                            subscriptionId,
                            subscriptionStatus,
                            eventCreated,
                            eventId,
                            updatedAt: new Date(),
                        },
                        $setOnInsert: { createdAt: new Date() },
                    },
                    { upsert: true, session }
                );

                updated = true;
            });
        } finally {
            await session.endSession();
        }

        return res.json({ updated, stale });
    } catch (error) {
        return handleError(res, error);
    }
});

app.get('/users', async (req, res) => {
    try {
        const cursor = users.find({});
        const result = await cursor.toArray();
        res.send(result);
    } catch (error) {
        handleError(res, error);
    }
});

// public job discovery api's
app.get('/public/jobs', async (req, res) => {
    try {
        const filter = buildPublicJobFilter(req.query);
        const page = Math.max(1, Math.floor(queryNumber(req.query.page) ?? 1));
        const pageSize = Math.min(
            50,
            Math.max(
                1,
                Math.floor(queryNumber(req.query.limit) ?? PUBLIC_JOB_PAGE_SIZE)
            )
        );

        const total = await jobs.countDocuments(filter);
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const safePage = Math.min(page, totalPages);

        const docs = await jobs
            .find(filter)
            .sort(getPublicJobSort(req.query.sort))
            .skip((safePage - 1) * pageSize)
            .limit(pageSize)
            .toArray();

        const [companyMaps, facets, stats] = await Promise.all([
            loadCompaniesForJobs(docs),
            getPublicJobFacets(),
            getPublicStats(),
        ]);

        return res.json({
            jobs: docs.map((job) =>
                toPublicJob(job, findCompanyForJob(job, companyMaps))
            ),
            total,
            page: safePage,
            pageSize,
            totalPages,
            facets,
            stats,
        });
    } catch (error) {
        return handleError(res, error);
    }
});

app.get('/public/jobs/:jobId', async (req, res) => {
    try {
        const job = await jobs.findOne({
            ...idFilter(req.params.jobId),
            status: 'active',
        });

        if (!job) {
            return res.status(404).json({ error: "We couldn't find that job." });
        }

        const similarDocs = await jobs
            .find({
                status: 'active',
                category: job.category,
                _id: { $ne: job._id },
            })
            .sort({ createdAt: -1 })
            .limit(3)
            .toArray();

        const [companyMaps, similarMaps] = await Promise.all([
            loadCompaniesForJobs([job]),
            loadCompaniesForJobs(similarDocs),
        ]);

        return res.json({
            job: toPublicJob(job, findCompanyForJob(job, companyMaps)),
            similarJobs: similarDocs.map((similar) =>
                toPublicJob(similar, findCompanyForJob(similar, similarMaps))
            ),
        });
    } catch (error) {
        return handleError(res, error);
    }
});

app.get('/public/jobs/:jobId/application', ...seekerOnly, async (req, res) => {
    try {
        const application = await applications.findOne(
            {
                jobId: req.params.jobId,
                seekerId: req.seeker.id,
            },
            { projection: { status: 1, createdAt: 1, updatedAt: 1 } }
        );

        return res.json({
            application: application
                ? {
                    id: application._id.toString(),
                    status: application.status,
                    createdAt: toIsoDate(application.createdAt),
                    updatedAt: toIsoDate(application.updatedAt),
                }
                : null,
        });
    } catch (error) {
        return handleError(res, error);
    }
});

app.post('/public/jobs/:jobId/apply', ...seekerOnly, async (req, res) => {
    try {
        const job = await jobs.findOne({
            ...idFilter(req.params.jobId),
            status: 'active',
        });

        if (!job) {
            return res.status(404).json({ error: "We couldn't find that job." });
        }

        const deadline = toIsoDate(job.deadline);

        if (deadline && new Date(deadline).getTime() < Date.now()) {
            return res.status(409).json({
                error: 'Applications for this role have closed.',
            });
        }

        const existing = await applications.findOne({
            jobId: job._id.toString(),
            seekerId: req.seeker.id,
        });

        if (existing) {
            return res.status(409).json({
                error: 'You have already applied to this job.',
            });
        }

        const plan = SEEKER_PLANS[req.seeker.plan];
        const usedThisMonth = await applications.countDocuments({
            seekerId: req.seeker.id,
            createdAt: { $gte: getStartOfMonth() },
        });

        if (
            Number.isFinite(plan.monthlyApplicationLimit) &&
            usedThisMonth >= plan.monthlyApplicationLimit
        ) {
            return res.status(403).json({
                error: `You've reached the ${plan.label} plan limit of ${plan.monthlyApplicationLimit} applications this month. Upgrade your plan to apply to more roles.`,
            });
        }

        const coverLetter = trimmed(req.body?.coverLetter).slice(0, 5000);
        const now = new Date();
        const result = await applications.insertOne({
            jobId: job._id.toString(),
            recruiterId:
                job.recruiterId?.toString?.() ?? job.recruiterId ?? null,
            seekerId: req.seeker.id,
            seekerName: req.seeker.name,
            seekerEmail: req.seeker.email,
            jobTitle: trimmed(job.title) || 'Untitled job',
            companyName: toJobCompanyName(job.company),
            coverLetter: coverLetter || null,
            status: 'applied',
            createdAt: now,
            updatedAt: now,
        });

        await jobs.updateOne(
            { _id: job._id },
            { $inc: { applicantsCount: 1 }, $set: { updatedAt: now } }
        );

        return res.status(201).json({
            applicationId: result.insertedId.toString(),
            status: 'applied',
            message: `Your application for "${trimmed(job.title) || 'this role'}" was submitted.`,
        });
    } catch (error) {
        return handleError(res, error);
    }
});

app.get('/public/applications', ...seekerOnly, async (req, res) => {
    try {
        const filter = { seekerId: req.seeker.id };
        const jobId = queryString(req.query.jobId);

        if (jobId) {
            filter.jobId = jobId;
        }

        const docs = await applications
            .find(filter)
            .sort({ createdAt: -1 })
            .toArray();

        const jobObjectIds = [
            ...new Set(docs.map((doc) => toText(doc.jobId)).filter(Boolean)),
        ]
            .filter((id) => ObjectId.isValid(id))
            .map((id) => new ObjectId(id));

        const jobDocs = jobObjectIds.length
            ? await jobs.find({ _id: { $in: jobObjectIds } }).toArray()
            : [];

        const companyMaps = await loadCompaniesForJobs(jobDocs);
        const jobsById = new Map(
            jobDocs.map((job) => [job._id.toString(), job])
        );

        const plan = SEEKER_PLANS[req.seeker.plan];
        const applicationsUsed = await applications.countDocuments({
            seekerId: req.seeker.id,
            createdAt: { $gte: getStartOfMonth() },
        });
        const applicationLimit = Number.isFinite(plan.monthlyApplicationLimit)
            ? plan.monthlyApplicationLimit
            : null;

        return res.json({
            applications: docs.map((doc) => {
                const job = jobsById.get(toText(doc.jobId)) ?? null;

                return {
                    id: doc._id.toString(),
                    jobId: toText(doc.jobId),
                    jobTitle:
                        toText(doc.jobTitle) ||
                        trimmed(job?.title) ||
                        'Untitled job',
                    companyName:
                        toText(doc.companyName) ||
                        toJobCompanyName(job?.company) ||
                        null,
                    status: toApplicationStatus(doc.status),
                    coverLetter: toText(doc.coverLetter) || null,
                    createdAt: toIsoDate(doc.createdAt),
                    updatedAt: toIsoDate(doc.updatedAt),
                    job: job
                        ? toPublicJob(
                            job,
                            findCompanyForJob(job, companyMaps)
                        )
                        : null,
                };
            }),
            total: docs.length,
            plan: req.seeker.plan,
            planLabel: plan.label,
            applicationLimit,
            applicationsUsed,
            applicationsRemaining:
                applicationLimit === null
                    ? null
                    : Math.max(0, applicationLimit - applicationsUsed),
        });
    } catch (error) {
        return handleError(res, error);
    }
});

// job related api's
app.get('/jobs', ...recruiterOnly, async (req, res) => {
    try {
        const result = await jobs
            .find(recruiterFilter(req.recruiter.id))
            .sort({ createdAt: -1 })
            .toArray();

        res.json({
            jobs: result.map(toRecruiterJob).filter((job) => job !== null),
        });
    } catch (error) {
        handleError(res, error);
    }
});

app.get('/jobs/:jobId', ...recruiterOnly, async (req, res) => {
    try {
        const job = await jobs.findOne(
            jobFilter(req.recruiter.id, req.params.jobId)
        );

        if (!job) {
            return res.status(404).json({ error: "We couldn't find that job." });
        }

        return res.json({ job: toRecruiterJob(job) });
    } catch (error) {
        return handleError(res, error);
    }
});

app.get('/jobs/:jobId/applicants', ...recruiterOnly, async (req, res) => {
    try {
        const job = await jobs.findOne(
            jobFilter(req.recruiter.id, req.params.jobId)
        );

        if (!job) {
            return res.status(404).json({ error: "We couldn't find that job." });
        }

        const jobId = job._id.toString();
        const docs = await applications
            .find({ jobId: { $in: idVariants(jobId) } })
            .sort({ createdAt: -1 })
            .toArray();

        return res.json({
            jobId,
            jobTitle: trimmed(job.title) || 'Untitled job',
            total: docs.length,
            applicants: docs.map((doc) => ({
                id: doc._id.toString(),
                seekerId: toText(doc.seekerId),
                name: toText(doc.seekerName) || 'Candidate',
                email: toText(doc.seekerEmail) || null,
                coverLetter: toText(doc.coverLetter) || null,
                status: toApplicationStatus(doc.status),
                createdAt: toIsoDate(doc.createdAt),
                updatedAt: toIsoDate(doc.updatedAt),
            })),
        });
    } catch (error) {
        return handleError(res, error);
    }
});

app.get('/workspace', ...recruiterOnly, async (req, res) => {
    try {
        res.json(await getWorkspace(req.recruiter.id));
    } catch (error) {
        handleError(res, error);
    }
});

app.post('/jobs', ...recruiterOnly, async (req, res) => {
    try {
        const payload = readJobPayload(req.body);
        const fieldErrors = validateJobPayload(payload);

        if (fieldErrors) {
            return res
                .status(400)
                .json({ error: 'Please fix the highlighted fields and try again.', fieldErrors });
        }

        const { company, error } = await checkPublishAllowed(req.recruiter.id, {
            isPublishing: payload.status === 'active',
        });

        if (error) {
            return res.status(409).json({ error });
        }

        if (!company && !payload.companyName) {
            return res.status(400).json({
                error: 'Add a company name before saving this job.',
                fieldErrors: { companyName: ['Add a company name'] },
            });
        }

        const now = new Date();
        const result = await jobs.insertOne({
            recruiterId: req.recruiter.id,
            recruiterEmail: req.recruiter.email,
            recruiterName: req.recruiter.name,
            company: buildJobCompany(company, payload.companyName),
            title: payload.title,
            category: payload.category,
            type: payload.type,
            location: payload.location,
            salary: payload.salary,
            deadline: payload.deadline,
            responsibilities: payload.responsibilities,
            requirements: payload.requirements,
            benefits: payload.benefits,
            status: payload.status,
            applicantsCount: 0,
            createdAt: now,
            updatedAt: now,
        });

        res.status(201).json({
            jobId: result.insertedId.toString(),
            jobStatus: payload.status,
            message:
                payload.status === 'draft'
                    ? `"${payload.title}" was saved as a draft.`
                    : `"${payload.title}" is now live and visible to job seekers.`,
        });
    } catch (error) {
        handleError(res, error);
    }
});

app.patch('/jobs/:jobId/status', ...recruiterOnly, async (req, res) => {
    try {
        const nextStatus = req.body?.status;

        if (nextStatus !== 'active' && nextStatus !== 'closed') {
            return res.status(400).json({ error: "That job status isn't supported." });
        }

        const job = await jobs.findOne(
            jobFilter(req.recruiter.id, req.params.jobId),
            { projection: { title: 1, status: 1 } }
        );

        if (!job) {
            return res.status(404).json({ error: "We couldn't find that job." });
        }

        const currentStatus = JOB_STATUSES.includes(job.status)
            ? job.status
            : 'draft';
        const title = trimmed(job.title) || 'This job';

        if (currentStatus === nextStatus) {
            return res.json({
                id: job._id.toString(),
                title,
                status: nextStatus,
                message: `${title} is already ${nextStatus}.`,
            });
        }

        if (nextStatus === 'active') {
            const { error } = await checkPublishAllowed(req.recruiter.id, {
                isPublishing: true,
            });

            if (error) {
                return res.status(409).json({ error });
            }
        }

        await jobs.updateOne(jobFilter(req.recruiter.id, req.params.jobId), {
            $set: { status: nextStatus, updatedAt: new Date() },
        });

        res.json({
            id: job._id.toString(),
            title,
            status: nextStatus,
            message:
                nextStatus === 'active'
                    ? `${title} is live again.`
                    : `${title} was closed to new applicants.`,
        });
    } catch (error) {
        handleError(res, error);
    }
});

app.patch('/jobs/:jobId', ...recruiterOnly, async (req, res) => {
    try {
        const existing = await jobs.findOne(
            jobFilter(req.recruiter.id, req.params.jobId),
            { projection: { status: 1 } }
        );

        if (!existing) {
            return res
                .status(404)
                .json({ error: "We couldn't find that job. It may have been deleted." });
        }

        const payload = readJobPayload(req.body);
        const fieldErrors = validateJobPayload(payload);

        if (fieldErrors) {
            return res
                .status(400)
                .json({ error: 'Please fix the highlighted fields and try again.', fieldErrors });
        }

        const currentStatus = JOB_STATUSES.includes(existing.status)
            ? existing.status
            : 'draft';
        const isPublishing =
            payload.status === 'active' && currentStatus !== 'active';

        const { company, error } = await checkPublishAllowed(req.recruiter.id, {
            isPublishing,
        });

        if (error) {
            return res.status(409).json({ error });
        }

        if (!company && !payload.companyName) {
            return res.status(400).json({
                error: 'Add a company name before saving this job.',
                fieldErrors: { companyName: ['Add a company name'] },
            });
        }

        const result = await jobs.updateOne(
            jobFilter(req.recruiter.id, req.params.jobId),
            {
                $set: {
                    company: buildJobCompany(company, payload.companyName),
                    title: payload.title,
                    category: payload.category,
                    type: payload.type,
                    location: payload.location,
                    salary: payload.salary,
                    deadline: payload.deadline,
                    responsibilities: payload.responsibilities,
                    requirements: payload.requirements,
                    benefits: payload.benefits,
                    status: payload.status,
                    updatedAt: new Date(),
                },
            }
        );

        if (result.matchedCount === 0) {
            return res
                .status(404)
                .json({ error: "We couldn't find that job. It may have been deleted." });
        }

        return res.json({
            jobId: req.params.jobId,
            jobStatus: payload.status,
            message:
                payload.status === 'draft'
                    ? currentStatus === 'active'
                        ? `"${payload.title}" was moved to drafts and is no longer public.`
                        : `"${payload.title}" was saved as a draft.`
                    : currentStatus === 'active'
                        ? `"${payload.title}" was updated.`
                        : `"${payload.title}" is now live and visible to job seekers.`,
        });
    } catch (error) {
        return handleError(res, error);
    }
});

app.delete('/jobs/:jobId', ...recruiterOnly, async (req, res) => {
    try {
        const job = await jobs.findOne(jobFilter(req.recruiter.id, req.params.jobId), {
            projection: { title: 1 },
        });

        if (!job) {
            return res.status(404).json({ error: "We couldn't find that job." });
        }

        await jobs.deleteOne(jobFilter(req.recruiter.id, req.params.jobId));

        const title = trimmed(job.title) || 'This job';
        return res.json({ id: job._id.toString(), title, message: `${title} was deleted.` });
    } catch (error) {
        return handleError(res, error);
    }
});

app.listen(port, () => {
    console.log(`Hireloop bot listening on port ${port}`);
});
