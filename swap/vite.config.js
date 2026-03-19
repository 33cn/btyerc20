import {defineConfig, loadEnv}  from "vite";
import dotenv from 'dotenv';
dotenv.config({ path: '.env.chain' });

export default defineConfig(({ mode })=> {
    const env = loadEnv(mode, process.cwd());
    return {
        build : {
            base: '/',
            outDir: 'dist',
            emptyOutDir: true,
            rollupOptions:{
                input: {
                    main: './index.html',
                },
                output: {
                    assetFileNames: '[name].[hash].[ext]',
                    chunkFileNames: '[name].[hash].js',
                    entryFileNames: '[name].[hash].js'
                }
            }
        },
        resolve: {
            alias: {
                '@': './src',
            }
        },
        css: {
            devSourcemap: true,
        },
        publicPath: './src/',
        define: {
            'process.env': process.env
        },
        server:{
            https: false,
            host: '0.0.0.0',
            port : 80,
            cors : true
        }
    };
});