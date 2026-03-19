nvm管理器
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.38.0/install.sh | bash

source ~/.bashrc

使用nvm安装最新版本的Node.js：
nvm install node

将安装的最新版本设置为默认Node.js版本：
nvm alias default node


安装react-device-detect
npm install react-device-detect

安装ethers
npm install ethers

安装ethereum-provider
npm install @walletconnect/ethereum-provider

支持本地https(centos)
1. 安装证书支持
sudo yum install nss-tools
wget -O mkcert https://github.com/FiloSottile/mkcert/releases/download/v1.4.3/mkcert-v1.4.3-linux-amd64
chmod +x mkcert
sudo mv mkcert /usr/local/bin/

2. 生成证书
    mkcert localhost 
3. 安装
   mkcert -install

在项目目录下安装 plugin-basic-ssl 
npm install -D @vitejs/plugin-basic-ssl

在vite.config.js或vite.config.ts配置文件中添加以下配置：
import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig({
    plugins: [basicSsl()],
    server: {
    https: true,
    // 其他配置...
    },
});

