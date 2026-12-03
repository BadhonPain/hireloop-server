import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { MongoClient } from 'mongodb';

const app = express();
const port = process.env.PORT || 5000;
const client = new MongoClient(`mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASSWORD}@cluster0.kctcobi.mongodb.net/`);

// middleware
app.use(express.json());
app.use(cors());

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const connectDB = await connectToMongoDB();
const database = connectDB.db('hireloop-db');
const users = database.collection('user');



app.get('/', (req, res) => {
  res.send('Welcome to Hireloop !');
});

app.get('/users', async(req,res) => {
    const cursor = users.find({});
    const result = await cursor.toArray();
    res.send(result);
})

app.listen(port, ()=>{
    console.log(`Hireloop bot listening on port ${port}`)
})