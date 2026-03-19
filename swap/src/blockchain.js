import {Contract, ethers, formatUnits, parseUnits, toBeHex} from 'ethers';

const isDebug = import.meta.env.VITE_DEBUG_MODE;

export  class  BlockchainHelper {

    constructor() {
        this.provider = null;
        this.signer = null;
        this.account = null;
        this.nodeProvider = null;
    }

    // 获取链的节点提供者URL
    getNodeProviderUrl(chainName) {
        const providerKey = `VITE_${chainName.toUpperCase()}_PROVIDER_URL`;
        return import.meta.env[providerKey];
    }

    // 初始化节点提供者
    async initNodeProvider(chainName) {
        const providerUrl = this.getNodeProviderUrl(chainName);
        if (!providerUrl || providerUrl.trim() === '') {
            console.error(`No provider URL found for chain: ${chainName}`);
            throw new Error(`未配置 ${chainName} 链的 RPC 节点 URL，请在环境变量中设置 VITE_${chainName.toUpperCase()}_PROVIDER_URL`);
        }
        
        try {
            // 验证 URL 格式
            new URL(providerUrl);
            
            this.nodeProvider = new ethers.JsonRpcProvider(providerUrl, undefined, {
                staticNetwork: true
            });
            
            // 测试连接
            try {
                await this.nodeProvider.getBlockNumber();
                console.log(`Node provider initialized for ${chainName}: ${providerUrl}`);
            } catch (testError) {
                console.warn(`Warning: Failed to connect to ${chainName} node at ${providerUrl}:`, testError.message);
                // 即使测试失败，也返回 provider，因为可能是网络暂时问题
                console.log(`Node provider created for ${chainName} (connection test failed, but provider is available)`);
            }
            
            return this.nodeProvider;
        } catch (error) {
            if (error instanceof TypeError && error.message.includes('Invalid URL')) {
                console.error(`Invalid provider URL for ${chainName}: ${providerUrl}`);
                throw new Error(`无效的 RPC 节点 URL: ${providerUrl}`);
            }
            console.error(`Error initializing node provider for ${chainName}:`, error);
            throw new Error(`初始化 ${chainName} 链节点连接失败: ${error.message}`);
        }
    }

    // 获取节点提供者（如果未初始化则自动初始化）
    async getNodeProvider(chainName) {
        if (!this.nodeProvider) {
            try {
                return await this.initNodeProvider(chainName);
            } catch (error) {
                console.error(`Failed to get node provider for ${chainName}:`, error);
                // 如果初始化失败，尝试重新初始化
                this.nodeProvider = null;
                
                // 提供更友好的错误信息
                if (error.message && error.message.includes('Failed to fetch')) {
                    const providerUrl = this.getNodeProviderUrl(chainName);
                    throw new Error(`无法连接到 ${chainName} 链节点 (${providerUrl})。请检查：\n1. 网络连接是否正常\n2. RPC 节点是否可用\n3. 是否存在 CORS 限制`);
                }
                throw error;
            }
        }
        
        // 验证现有 provider 是否仍然有效
        try {
            await this.nodeProvider.getBlockNumber();
        } catch (error) {
            console.warn(`Node provider connection lost, reinitializing...`);
            this.nodeProvider = null;
            try {
                return await this.initNodeProvider(chainName);
            } catch (reinitError) {
                console.error(`Failed to reinitialize node provider for ${chainName}:`, reinitError);
                throw reinitError;
            }
        }
        
        return this.nodeProvider;
    }

    getChainConfig(chainName){
        let chainConfigString;
        if(isDebug === "yes"){
            chainConfigString = import.meta.env.VITE_TEST_CHAIN_CONFIG;
        }else{
            chainConfigString = import.meta.env.VITE_REAL_CHAIN_CONFIG;
        }
        let chainConfig = JSON.parse(chainConfigString);
        return chainConfig[chainName];
    }

    getCoinConfig(chainName, coinName, fieldName){
        let coinConfigString;
        coinConfigString = import.meta.env.VITE_SUPPORT_COIN_CONFIG;
        let coinConfig = JSON.parse(coinConfigString);
        coinConfig = coinConfig['payfromcoin'][chainName];
        if(fieldName === 'contract'){
            if(isDebug === "yes"){
                return coinConfig[coinName]['test_contract'];
            }else{
                return coinConfig[coinName]['contract'];
            }
        }else{
            return coinConfig[coinName][fieldName];
        }
    }

    getAbiContract(chainName, coinName){
        let abiName = 'VITE_'+ chainName+ '_'+coinName +'_ABI';
        if(isDebug === "yes"){
            abiName = 'VITE_'+ chainName+ '_'+coinName +'_TESTLN_ABI';
        }
        console.log(abiName);
        const abiString = import.meta.env[abiName];
        return JSON.parse(abiString);
    }

    async checkNetwork(requiredChainName) {
        console.log("in checkNetwork");
        let chainParams = this.getChainConfig(requiredChainName);
        let requiredChainId = chainParams.chainId;
        return new Promise(async (resolve, reject) => {
            if(this.provider){
                try{
                    const flag = await this.provider.getNetwork().then(network => {
                        return toBeHex(network.chainId) === requiredChainId;
                    });
                    if(flag === false){
                        const res = await this.switchNetwork(chainParams);
                        resolve(res);
                    }else{
                        resolve("switched");
                    }
                }catch (e) {
                    reject(e);
                }
            }else{
                reject(new Error('Wallet not connected'));
            }
        });
    }

    async switchNetwork(requiredChainParams){
        console.log("in switchNetwork");
        return new Promise(async (resolve, reject) => {
            if(this.provider){
                try{
                    await this.provider.send("wallet_switchEthereumChain", [{chainId: requiredChainParams.chainId}]);
                    resolve("switched");
                }catch (error) {
                    if (error.error.code === 4902) {
                        try {
                            await this.provider.send("wallet_addEthereumChain", [requiredChainParams])
                            resolve("switched");
                        }catch (addError) {
                            reject(addError);
                        }
                    }else{
                        reject(error);
                    }
                }
            }else{
                reject(new Error('Wallet not connected'));
            }
        });
    }

    async getAccounts(){
        return new Promise(async (resolve, reject)=>  {
            try{
                if(this.provider){
                    const accounts = await this.provider.send('eth_requestAccounts');
                    resolve(accounts);
                }else{
                    throw new Error('Wallet not connected');
                }
            }catch (e) {
                reject(e);
            }
        });
    }

    async getNetwork() {
        if(this.provider){
            return this.provider.getNetwork();
        }else{
            console.error('Wallet not connected');
            return null;
        }
    }

    async getBalance(chainName='BSC', coin = 'USDT') {
        return new Promise(async (resolve, reject) => {
            if (this.signer) {
                try{
                    let balance;
                    const isToken = this.getCoinConfig(chainName, coin, 'istoken');
                    if(isToken === false){
                        let chainConfig = this.getChainConfig(chainName);
                        balance =  await this.provider.getBalance(this.account);
                        balance = formatUnits(balance, chainConfig['decimals']);
                    }else{
                        const contractAddr = this.getCoinConfig(chainName, coin, 'contract');
                        const abi = this.getAbiContract(chainName, coin);
                        const contract = new Contract(contractAddr, abi, this.signer);
                        balance = await contract.balanceOf(this.account);
                        const decimals = await contract.decimals()
                        balance = formatUnits(balance, decimals);
                    }
                    resolve(balance);
                }catch (e) {
                    reject(e);
                }
            }else{
                reject(new Error("wallet not connected"));
            }
        });
    }

    async connectWallet(provider, requiredChainName = 'BSC') {
        try {
            this.provider = new ethers.BrowserProvider(provider);
            const res = await this.checkNetwork(requiredChainName);
            console.log(res);
            if(res === "switched"){
                this.provider = new ethers.BrowserProvider(provider);
            }
            this.signer = await this.provider.getSigner();
            this.account = await this.signer.getAddress();
            
            // 设置sessionStorage
            sessionStorage.setItem('userAddress', this.account);
            sessionStorage.setItem('connectWallet', 'ethereum');
            
            // 更新UI显示登录状态
            if (typeof window !== 'undefined' && window.showLoggedInUI) {
                window.showLoggedInUI();
            }
            
            console.log('User is connected:', {address: this.account, type: 'ethereum'});
            return this.account;
        }catch (error) {
            console.error('Failed to connect wallet:', error);
            throw error;
        }
    }

    async sendTransaction(tx){
        return new Promise(async (resolve, reject)=>{
            if(this.signer){
                try{
                    const sendTx = await this.signer.sendTransaction(tx);
                    resolve(sendTx);
                }catch (e) {
                    reject(e);
                }
            }else{
                reject(new Error("Wallet not connected"));
            }
        });
    }

    async createTransaction(former, receiver, chainName, coin, amount="0"){
        return new Promise(async (resolve, reject) => {
            if (this.signer) {
                try{
                    let txRequest = {};
                    const chainConfig = this.getChainConfig(chainName);
                    const decimals = chainConfig['decimals'];
                    const amountInWei = parseUnits(amount, decimals);
                    const isToken = this.getCoinConfig(chainName, coin, 'istoken');
                    if(isToken === true){
                        const contractAddr = this.getCoinConfig(chainName, coin, 'contract');
                        const abi = this.getAbiContract(chainName, coin);
                        const contract = new Contract(contractAddr, abi, this.signer);
                        txRequest.data = contract.interface.encodeFunctionData("transfer", [receiver, amountInWei]);
                        txRequest.to = contractAddr;
                    }else{
                        txRequest.to = receiver;
                        txRequest.value = amountInWei;
                    }
                    const fromAddress = await this.signer.getAddress();
                    if(fromAddress !== former){
                        throw new Error("The from address is not the same as the connected wallet address");
                    }
                    //const nonce = await this.provider.getTransactionCount(fromAddress);
                    const nonce = await this.signer.getNonce("pending");
                    const network = await this.provider.getNetwork();
                    const chainId = network.chainId;
                    txRequest.gasLimit = BigInt("210000");
                    txRequest.nonce = nonce;
                    txRequest.chainId = toBeHex(chainId);
                    txRequest.from = fromAddress;
                    const tx = await this.signer.populateTransaction(txRequest);
                    resolve(tx);
                }catch (e) {
                    reject(e);
                }
            }else{
                reject(new Error("Wallet not connected"));
            }
        });
    }

    async disconnectWallet() {
        this.provider = null;
        this.signer = null;
        this.account = null;
        sessionStorage.removeItem('userAddress');
        sessionStorage.removeItem('connectWallet');
    }

        // 新增OrderBook合约交互方法
    async getOrderBookContract(useSigner = true) {
        const contractAddr = import.meta.env.VITE_ORDERBOOK_CONTRACT_ADDRESS;
        const abi = JSON.parse(import.meta.env.VITE_BTY_ORDERBOOK_ABI);
        const provider = useSigner && this.signer ? this.signer : await this.getNodeProvider('BTY');
        return new Contract(contractAddr, abi, provider);
    }

    // 通用erc20 合约交互方法
    async getErc20Contract(tokenAddress, useSigner = true) {
        // 尝试从环境变量获取ERC20 ABI，如果不存在则使用内置ABI
        let abi;
        try {
            if (import.meta.env.VITE_ERC20_ABI) {
                abi = JSON.parse(import.meta.env.VITE_ERC20_ABI);
            } else {
                // 使用内置的ERC20 ABI
                abi = [
                    "function symbol() external view returns (string memory)",
                    "function name() external view returns (string memory)",
                    "function decimals() external view returns (uint8)",
                    "function balanceOf(address owner) external view returns (uint256)",
                    "function transfer(address to, uint256 value) external returns (bool)",
                    "function approve(address spender, uint256 value) external returns (bool)",
                    "function allowance(address owner, address spender) external view returns (uint256)"
                ];
            }
        } catch (error) {
            console.error('Error parsing ERC20 ABI:', error);
            // 发生错误时使用内置ABI
            abi = [
                "function symbol() external view returns (string memory)",
                "function name() external view returns (string memory)",
                "function decimals() external view returns (uint8)"
            ];
        }
        
        // 总是使用节点提供者作为provider，因为signer可能不支持读操作
        let nodeProvider;
        try {
            nodeProvider = await this.getNodeProvider('BTY');
        } catch (error) {
            console.error('Failed to get node provider for ERC20 contract:', error);
            throw new Error(`无法连接到 BTY 链节点: ${error.message}`);
        }
        
        if (!nodeProvider) {
            console.error('Node provider is null, cannot create ERC20 contract');
            throw new Error('BTY 链节点提供者不可用，请检查网络连接和 RPC 配置');
        }
        
        console.log('Using node provider for ERC20 contract:', nodeProvider);
        
        return new Contract(tokenAddress, abi, nodeProvider);
    }

    // 创建买单
    async createBuyOrder(token, price, amount) {
        const contract = await this.getOrderBookContract();
        const ethAmount = (price * amount) / 1e18;
        return contract.createBuyOrder(token, price, amount, {
            value: ethers.parseEther(ethAmount.toString())
        });
    }

    // 创建卖单
    async createSellOrder(token, price, amount) {
        const contract = await this.getOrderBookContract();
        return contract.createSellOrder(token, price, amount);
    }

    // 填充订单
    async fillOrder(orderId, amount, permit = "0x") {
        const contract = await this.getOrderBookContract();
        console.log(`BlockchainHelper.fillOrder called with: orderId=${orderId}, amount=${amount}, permit=${permit}`);
        
        // 获取订单详情，判断订单类型和计算所需金额
        const order = await contract.orders(orderId);
        const orderType = Number(order.orderType); // 0=BUY, 1=SELL
        
        let txOptions = {};
        
        // 如果是吃sell单（订单类型为SELL），用户需要支付ETH/BTY
        if (orderType === 1) {
            // 使用BigInt直接计算，避免溢出
            // order.price和amount都是BigInt类型
            const price = order.price;
            const fillAmount = BigInt(amount);
            
            // 计算所需ETH/BTY金额：price * amount / 1e18
            // price是1 token需要多少wei的ETH（BigInt）
            // amount是要购买的token数量（BigInt，wei单位）
            // 除以1e18是因为price已经是乘以1e18的格式
            const ethAmountWei = (price * fillAmount) / BigInt(1e18);
            
            txOptions.value = ethAmountWei;
            console.log(`Fill SELL order: calculating ${ethAmountWei} wei ETH required for ${fillAmount} wei tokens at price ${price} wei/ETH`);
        }
        
        // 确保permit始终传递，即使是0x
        const tx = await contract.fillOrder(orderId, amount, permit, txOptions);
        console.log(`Calling fillOrder with permit: transaction hash=${tx.hash}, permit=${permit}, value=${txOptions.value || 0}`);
        
        return tx;
    }

    // 取消订单
    async cancelOrder(orderId) {
        const contract = await this.getOrderBookContract();
        return contract.cancelOrder(orderId);
    }

    // 添加代币到允许列表（仅 owner 可调用），同时转账 100 BTY
    async addToken(tokenAddress) {
        const contract = await this.getOrderBookContract(true); // 需要 signer，因为需要 owner 权限
        // 在调用 addToken 时直接转账 100 BTY
        const amountInWei = ethers.parseEther('100');
        try {
            return await contract.addToken(tokenAddress, {
                value: amountInWei
            });
        } catch (error) {
            // 如果合约不支持 payable，会抛出错误
            if (error.message && (error.message.includes('non-payable') || error.message.includes('value'))) {
                throw new Error('合约的 addToken 方法不支持接收 ETH。请确保合约的 addToken 方法已标记为 payable，或者修改合约以支持在添加代币时接收 ETH。');
            }
            throw error;
        }
    }

    // 获取活跃买单
    async getActiveBuyOrders(token, offset = 0, limit = 50) {
        // 读取操作，使用节点提供者
        const contract = await this.getOrderBookContract(false);
        return contract.getActiveBuyOrdersByToken(token, offset, limit);
    }

    // 获取活跃卖单
    async getActiveSellOrders(token, offset = 0, limit = 50) {
        // 读取操作，使用节点提供者
        const contract = await this.getOrderBookContract(false);
        return contract.getActiveSellOrdersByToken(token, offset, limit);
    }

    // 移除了getOrdersByUser方法，因为不再需要获取用户的所有订单
    // 现在只使用getAllBuyOrdersByToken和getAllSellOrdersByToken方法

    // 订单簿事件监听现在由 orderbook.js 中的 startOrderBookEventListener 函数处理
    // 这个函数已经被废弃，不再使用
    async startOrderBookEventListener() {
        console.warn('blockchain.js.startOrderBookEventListener is deprecated, please use orderbook.js.startOrderBookEventListener instead');
    }
    
    // 更新订单簿函数也由 orderbook.js 处理
    // 这个函数已经被废弃，不再使用
    async updateOrderBook() {
        console.warn('blockchain.js.updateOrderBook is deprecated, please use orderbook.js.populateOrderBook instead');
    }

}