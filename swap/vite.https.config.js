import {defineConfig, loadEnv}  from "vite";
import basicSsl from '@vitejs/plugin-basic-ssl';

import dotenv from 'dotenv';
dotenv.config({ path: '.env.chain' });

export default defineConfig(({ mode })=> {
    const env = loadEnv(mode, process.cwd());
    return {
        plugins: [basicSsl()],
        build : {
            rollupOptions:{
                input : {
                    main : 'public/index.html'
                },
                output: {
                    assetFileNames: '[name].[hash].[ext]',
                    chunkFileNames: '[name].[hash].js',
                    entryFileNames: '[name].[hash].js'
                }
            }
        },
        define: {
            'process.env': process.env
        },
        server:{
            https: true,
            host: '0.0.0.0',
            port : 8080,
            cors : true
        }
    };
});