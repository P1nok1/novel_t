import mysql from 'mysql2/promise';
import dotenv from 'dotenv';  

dotenv.config(); 

const pool = mysql.createPool({
  host: process.env.DB_HOST,       // e.g., ://aivencloud.com
  port: Number(process.env.DB_PORT), // Crucial: Aiven does NOT use 3306
  user: process.env.DB_USER,       // usually 'avnadmin'
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,     // usually 'defaultdb'
  // 2. Prevent connection timeouts & dropped idle sockets
  connectTimeout: 20000,              // 20 seconds initial handshake timeout
  waitForConnections: true,
  connectionLimit: 10,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,       // Send keep-alive packet every 10s
});

export default pool;